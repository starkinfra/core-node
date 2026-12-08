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

// Only the outgoing HTTP call (the axios adapter) is replaced: key parsing and signature checks run for real.
describe('TestVerify', function () {
    let requests;
    let original;
    let publicKeysReply;
    let privateKeys;
    let signature;

    function replyWith(keys) {
        publicKeysReply = keys.map(key => ({ content: key.publicKey().toPem() }));
    }

    function verify() {
        return parse.verify(content, signature, stark.version, 'v2', host.infra, user, 'en-US', 15);
    }

    beforeEach(() => {
        requests = [];
        delete stark.cache['stark-public-keys'];
        delete stark.cache['stark-public-key'];
        privateKeys = [new Ellipticcurve.PrivateKey(), new Ellipticcurve.PrivateKey(), new Ellipticcurve.PrivateKey()];
        signature = Ellipticcurve.Ecdsa.sign(content, privateKeys[1]).toBase64();
        replyWith(privateKeys);
        original = axios.defaults.adapter;
        axios.defaults.adapter = async (config) => {
            requests.push(config);
            return { data: { publicKeys: publicKeysReply }, status: 200, statusText: '', headers: {}, config: config };
        };
    });

    afterEach(() => {
        axios.defaults.adapter = original;
        delete stark.cache['stark-public-keys'];
        delete stark.cache['stark-public-key'];
    });

    it('test_success_signature_from_second_key', async () => {
        assert.strictEqual(await verify(), content);
        assert.strictEqual(requests.length, 1);
    });

    it('test_success_asks_for_ten_keys', async () => {
        await verify();
        assert.ok(requests[0].url.endsWith('/public-key?limit=10'));
    });

    it('test_success_stale_cache_is_refetched', async () => {
        stark.cache['stark-public-keys'] = [new Ellipticcurve.PrivateKey().publicKey()];
        assert.strictEqual(await verify(), content);
        assert.strictEqual(requests.length, 1);
        assert.deepStrictEqual(
            stark.cache['stark-public-keys'].map(key => key.toPem()),
            privateKeys.map(key => key.publicKey().toPem())
        );
    });

    it('test_failure_no_match_refetches_once', async () => {
        replyWith([new Ellipticcurve.PrivateKey(), new Ellipticcurve.PrivateKey()]);
        await assert.rejects(verify(), (e) => {
            assert.ok(e instanceof error.InvalidSignatureError);
            assert.strictEqual(e.message, 'Provided signature and content do not match Stark public key');
            return true;
        });
        assert.strictEqual(requests.length, 2);
    });

    it('test_failure_empty_public_keys', async () => {
        replyWith([]);
        await assert.rejects(verify(), error.InvalidSignatureError);
        assert.strictEqual(requests.length, 2);
    });

    it('test_success_fetch_also_fills_the_single_key_cache', async () => {
        await verify();
        assert.strictEqual(stark.cache['stark-public-key'].toPem(), privateKeys[0].publicKey().toPem());
    });

    it('test_success_key_set_in_the_single_key_cache_is_used', async () => {
        stark.cache['stark-public-key'] = privateKeys[1].publicKey();
        assert.strictEqual(await verify(), content);
        assert.strictEqual(requests.length, 0);
    });
});
