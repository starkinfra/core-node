const api = require('./api');
const error = require('../error.js');
const rest = require('../utils/rest.js');
const stark = require('../../index.js');
const Ellipticcurve = require('starkbank-ecdsa');


exports.parseObjects = function (objects, resource, resourceClass) {
    if (objects == null)
        return null;

    let parsedObjects = [];
    for (let object of objects) {
        if (object instanceof resourceClass) {
            parsedObjects.push(object);
            continue;
        }
        object = Object.assign(new resource['class'](object), object);
        parsedObjects.push(object);
    }
    return parsedObjects;
}

exports.parseAndVerify = async function (resource, content, signature, sdkVersion, apiVersion, host, user, language, timeout) {
    content = await this.verify(content, signature, sdkVersion, apiVersion, host, user, language, timeout)

    let object = Object.assign(new resource['class'](api.lastName(resource['name'])), JSON.parse(content))
    if (resource['name'] === 'Event'){
        object = Object.assign(new resource['class'](), JSON.parse(content)['event']);
    }
    return object;
}

exports.verify = async function (content, signature, sdkVersion, apiVersion, host, user = null, language, timeout) {
    try {
        signature = Ellipticcurve.Signature.fromBase64(signature);
    } catch (e) {
        throw new error.InvalidSignatureError('The provided signature is not valid');
    }

    let cachedPublicKey = stark.cache['stark-public-key'];
    if (cachedPublicKey && Ellipticcurve.Ecdsa.verify(content, signature, cachedPublicKey)) {
        return content;
    }
    let pems = await fetchPublicKeyPems(sdkVersion, host, apiVersion, user, language, timeout);
    if (verifyAgainstListedKeys(content, signature, pems)) {
        return content;
    }
    throw new error.InvalidSignatureError('Provided signature and content do not match Stark public key');
}

// Only the first usable (newest) key is cached; a list with no usable key drops it so a withdrawn key is not trusted.
// Keys are parsed lazily so a match stops the parsing.
function verifyAgainstListedKeys(content, signature, pems) {
    let isFirstUsable = true;
    for (let pem of pems) {
        let publicKey = parsePublicKey(pem);
        if (publicKey === null)
            continue;
        if (isFirstUsable) {
            stark.cache['stark-public-key'] = publicKey;
            isFirstUsable = false;
        }
        if (Ellipticcurve.Ecdsa.verify(content, signature, publicKey))
            return true;
    }
    if (isFirstUsable)
        delete stark.cache['stark-public-key'];
    return false;
}

async function fetchPublicKeyPems(sdkVersion, host, apiVersion, user, language, timeout) {
    let response = await rest.getRaw(sdkVersion, host, apiVersion, 'public-key', user, language, timeout, {'limit': 10});
    let json = response.json();
    if (!json || !Array.isArray(json['publicKeys']))
        throw new error.InternalServerError({message: 'The /public-key response has no list of publicKeys'}, 200);
    return json['publicKeys'].map(publicKey => publicKey && publicKey['content']);
}

function parsePublicKey(pem) {
    // The list is external and starkbank-ecdsa throws bare Error/TypeError for a bad PEM or unknown curve (or a missing
    // content), so any throw here only means "key we cannot use".
    let publicKey;
    try {
        publicKey = Ellipticcurve.PublicKey.fromPem(pem);
    } catch (e) {
        return null;
    }
    if (publicKey.curve.name !== 'secp256k1')
        return null;
    return publicKey;
}
