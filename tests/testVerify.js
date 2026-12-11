const assert = require('assert');
const axios = require('axios').default;
const Ellipticcurve = require('starkbank-ecdsa');
const stark = require('../index.js');
const host = require('../starkcore/utils/host');
const parse = require('../starkcore/utils/parse.js');
const error = require('../starkcore/error.js');


const content = '{"event": {"id": "1"}}';
const user = new stark.Project({
    environment: 'sandbox',
    id: '5656565656565656',
    privateKey: new Ellipticcurve.PrivateKey().toPem()
});
const rsaPem = '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqDTx4h/lyuEb6KjMSAUs\nVvRHL9g+imOmtkeX5OdfzTnQTXVwR6vx+WCyOdD3NfVveE+Zu3DEzZ+MZp9IQFHu\nbN7dZmswDemHRah2i4/9UKk+sTajlfb7n+Z9jdv5Cr1dZpefqPzrGSK2UOwSOyMW\ndCRYCVPc6L20kt7ERU861HHwMuIjHyK83mXs32bbu23xNgcVxPQUzTnQR7ewCuBe\nAGPowrwD+iEuqJNvNPD/eQ7tKjDBkYlzkIpugvOzy3DwQIs/TbWBZhTaImyHp4ge\n/0ietyvodJEP0QfNPjGkxMxjtduWtMFvAkgF6p+F1CeS/SSxb36EzNjJOjFKK7KX\n8wIDAQAB\n-----END PUBLIC KEY-----\n';
const p256Pem = '-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEKjavTzHDqocFh2niRqG+DVszmDI2\neyoylC8JtPp6spg8V2cKObYhgWdMQLHbP0dmXtiW0koHXUt79LkAbhAFIA==\n-----END PUBLIC KEY-----\n';
const ed25519Pem = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAs9E7Y2AxH+tYiYhyW0i1LQO5AxyF6jDC/Vf4elLI1Nw=\n-----END PUBLIC KEY-----\n';
const badPem = '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n';

// Only the outgoing HTTP call (the axios adapter) is replaced: key parsing and signature checks run for real.
describe('TestVerify', function () {
    let requests;
    let original;
    let respond;
    let keys;
    let parseCount;
    let originalFromPem;

    const pemOf = key => key.publicKey().toPem();
    const sign = (key, text = content) => Ellipticcurve.Ecdsa.sign(text, key).toBase64();
    const verify = (signature, text = content) => parse.verify(text, signature, stark.version, 'v2', host.infra, user, 'en-US', 15);
    const reply = items => { respond = config => ({ data: { publicKeys: items }, status: 200, statusText: '', headers: {}, config: config }); };
    const replyWith = list => reply(list.map(key => ({ content: pemOf(key) })));
    const replyBody = data => { respond = config => ({ data: data, status: 200, statusText: '', headers: {}, config: config }); };
    const cached = () => stark.cache['stark-public-key'];

    beforeEach(() => {
        requests = [];
        delete stark.cache['stark-public-key'];
        keys = Array.from({ length: 10 }, () => new Ellipticcurve.PrivateKey());
        replyWith(keys);
        original = axios.defaults.adapter;
        axios.defaults.adapter = async (config) => {
            requests.push(config);
            return respond(config);
        };
        parseCount = 0;
        originalFromPem = Ellipticcurve.PublicKey.fromPem;
        Ellipticcurve.PublicKey.fromPem = function (pem) {
            parseCount++;
            return originalFromPem.call(this, pem);
        };
    });

    afterEach(() => {
        Ellipticcurve.PublicKey.fromPem = originalFromPem;
        axios.defaults.adapter = original;
        delete stark.cache['stark-public-key'];
    });

    it('test_success_signature_from_third_key_fetches_ten_keys_once_and_parses_only_three', async () => {
        assert.strictEqual(await verify(sign(keys[2])), content);
        assert.strictEqual(requests.length, 1);
        assert.ok(requests[0].url.endsWith('/public-key?limit=10'));
        assert.strictEqual(parseCount, 3);
    });

    it('test_success_signature_from_the_tenth_key_is_accepted_with_one_fetch', async () => {
        assert.strictEqual(await verify(sign(keys[9])), content);
        assert.strictEqual(requests.length, 1);
        assert.strictEqual(parseCount, 10);
    });

    it('test_success_cached_key_is_used_without_request_or_parsing', async () => {
        stark.cache['stark-public-key'] = keys[1].publicKey();
        assert.strictEqual(await verify(sign(keys[1])), content);
        assert.strictEqual(requests.length, 0);
        assert.strictEqual(parseCount, 0);
    });

    it('test_success_stale_cache_is_refetched_and_replaced_by_the_first_key', async () => {
        stark.cache['stark-public-key'] = new Ellipticcurve.PrivateKey().publicKey();
        assert.strictEqual(await verify(sign(keys[1])), content);
        assert.strictEqual(requests.length, 1);
        assert.strictEqual(cached().toPem(), pemOf(keys[0]));
    });

    it('test_failure_older_key_removed_from_the_api', async () => {
        await verify(sign(keys[1]));
        replyWith([keys[0]]);
        await assert.rejects(verify(sign(keys[1])), error.InvalidSignatureError);
    });

    it('test_failure_no_match_fetches_once', async () => {
        replyWith(keys.slice(0, 2));
        await assert.rejects(verify(sign(keys[2])), (e) => {
            assert.ok(e instanceof error.InvalidSignatureError);
            assert.strictEqual(e.message, 'Provided signature and content do not match Stark public key');
            return true;
        });
        assert.strictEqual(requests.length, 1);
    });

    it('test_failure_tampered_content_with_a_valid_signature', async () => {
        await assert.rejects(verify(sign(keys[0]), '{"event": {"id": "2"}}'), error.InvalidSignatureError);
    });

    it('test_failure_empty_list_drops_the_cached_key', async () => {
        stark.cache['stark-public-key'] = keys[0].publicKey();
        replyWith([]);
        await assert.rejects(verify(sign(keys[1])), error.InvalidSignatureError);
        assert.strictEqual(cached(), undefined);
    });

    it('test_failure_list_without_usable_key_drops_the_cached_key', async () => {
        stark.cache['stark-public-key'] = keys[0].publicKey();
        reply([{ content: rsaPem }, { content: p256Pem }, { content: badPem }]);
        await assert.rejects(verify(sign(keys[1])), error.InvalidSignatureError);
        assert.strictEqual(cached(), undefined);
    });

    it('test_failure_malformed_signature_makes_no_request', async () => {
        const derOfWrongStructure = ['3003040105', '3000', '020101', '30050201010500'].map(hex => Buffer.from(hex, 'hex').toString('base64'));
        for (const signature of [null, undefined, '', 'not-a-signature', ...derOfWrongStructure]) {
            await assert.rejects(verify(signature), error.InvalidSignatureError);
        }
        assert.strictEqual(requests.length, 0);
    });

    it('test_failure_well_formed_signature_with_r_and_s_zero_costs_one_request_and_is_rejected', async () => {
        const signature = Buffer.from('3006020100020100', 'hex').toString('base64');
        await assert.rejects(verify(signature), error.InvalidSignatureError);
        assert.strictEqual(requests.length, 1);
    });

    describe('unusable listed keys', function () {
        it('test_success_unusable_key_at_first_and_middle_position_is_skipped', async () => {
            for (const [label, position, pem] of [['bad', 1, badPem], ['rsa', 5, rsaPem], ['ed25519', 1, ed25519Pem], ['p256', 1, p256Pem]]) {
                const pems = keys.map(pemOf);
                pems[position - 1] = pem;
                reply(pems.map(item => ({ content: item })));
                assert.strictEqual(await verify(sign(keys[6])), content, `${label} at position ${position}`);
            }
        });

        it('test_failure_unusable_key_at_last_position_is_parsed_and_skipped_before_rejecting_an_unlisted_signer', async () => {
            for (const pem of [ed25519Pem, p256Pem, rsaPem, badPem]) {
                delete stark.cache['stark-public-key'];
                parseCount = 0;
                const pems = keys.map(pemOf);
                pems[9] = pem;
                reply(pems.map(item => ({ content: item })));
                await assert.rejects(verify(sign(new Ellipticcurve.PrivateKey())), error.InvalidSignatureError);
                assert.strictEqual(parseCount, 10);
                assert.strictEqual(cached().toPem(), pemOf(keys[0]));
            }
        });

        it('test_success_item_without_content_or_not_an_object_is_skipped', async () => {
            reply([{}, null, { content: pemOf(keys[1]) }]);
            assert.strictEqual(await verify(sign(keys[1])), content);
        });

        it('test_failure_signature_made_with_a_listed_p256_key_is_rejected_and_not_cached', async () => {
            const p256Key = new Ellipticcurve.PrivateKey(require('starkbank-ecdsa/ellipticcurve/curve').prime256v1);
            reply([{ content: pemOf(p256Key) }]);
            await assert.rejects(verify(sign(p256Key)), error.InvalidSignatureError);
            assert.strictEqual(cached(), undefined);
        });

        it('test_success_only_the_first_usable_key_is_cached_and_served_without_request', async () => {
            reply([{ content: p256Pem }, { content: rsaPem }, { content: pemOf(keys[0]) }, { content: pemOf(keys[1]) }]);
            assert.strictEqual(await verify(sign(keys[1])), content);
            assert.strictEqual(cached().toPem(), pemOf(keys[0]));
            assert.strictEqual(await verify(sign(keys[0])), content);
            assert.strictEqual(requests.length, 1);
        });
    });

    describe('transport and contract errors', function () {
        const httpError = (config, status) => new axios.AxiosError('x', 'ERR_BAD_RESPONSE', config, null, { status: status, data: {}, statusText: '', headers: {}, config: config });

        beforeEach(() => {
            stark.cache['stark-public-key'] = keys[0].publicKey();
        });

        afterEach(() => {
            assert.strictEqual(cached().toPem(), pemOf(keys[0]));
        });

        it('test_failure_http_500_rejects_with_internal_server_error_and_keeps_the_cached_key', async () => {
            respond = (config) => { throw httpError(config, 500); };
            await assert.rejects(verify(sign(keys[1])), error.InternalServerError);
        });

        it('test_failure_network_error_rejects_with_the_original_error_and_keeps_the_cached_key', async () => {
            respond = () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); };
            await assert.rejects(verify(sign(keys[1])), (e) => {
                assert.strictEqual(e.code, 'ECONNREFUSED');
                assert.ok(!(e instanceof error.InvalidSignatureError));
                return true;
            });
        });

        it('test_failure_response_without_a_list_of_public_keys_rejects_with_internal_server_error', async () => {
            const bodies = [{}, { publicKeys: 'not a list' }, { publicKeys: { content: 'x' } }, '<html>bad gateway</html>', '', null];
            for (const body of bodies) {
                replyBody(body);
                await assert.rejects(verify(sign(keys[1])), (e) => {
                    assert.ok(e instanceof error.InternalServerError, JSON.stringify(body));
                    assert.ok(!(e instanceof error.InvalidSignatureError));
                    return true;
                });
            }
        });
    });

    it('test_success_public_symbols_are_unchanged', () => {
        const rest = require('../starkcore/utils/rest.js');
        assert.deepStrictEqual(Object.keys(parse), ['parseObjects', 'parseAndVerify', 'verify']);
        assert.deepStrictEqual(Object.keys(rest).sort(), [
            'deleteId', 'deleteRaw', 'getContent', 'getId', 'getList', 'getPage', 'getPublicKey', 'getRaw',
            'getSubResource', 'patchId', 'patchMulti', 'patchRaw', 'post', 'postMulti', 'postRaw', 'postSingle',
            'postSubResource', 'putMulti', 'putRaw',
        ]);
    });
});
