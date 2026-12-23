import {
  decodeBase64,
  encodeBase64,
  fromHex,
  toHex,
  utf8Decode,
  utf8Encode
} from './util/bytes';
import {
  generateX25519KeyPair,
  hkdfSha256,
  hsalsa20,
  importX25519KeyPair,
  sha256,
  x25519RawSharedSecret
} from './crypto/crypto';
import {
  E2EEV2ClientSession,
  openE2EEV2Frame,
  sealE2EEV2Frame
} from './crypto/e2ee';

export interface SelfTestResult {
  name: string;
  passed: boolean;
  detail: string;
}

const CLIENT_SK_B64 = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=';
const CLIENT_PK_B64 = 'zo060cy2M+x7cMF4FKXHbs0CloUFDTRHRboFhw5YfVk=';
const DESKTOP_PK_B64 = 'pOCSkrZRwni5dyxWn1+puxPZBrRqtoyd+dwrRAn4ogk=';
const CLIENT_NONCE_B64 = 'AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM=';
const DESKTOP_NONCE_B64 = 'BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ=';
const EXPECTED_RAW_SHARED = '2ed76ab549b1e73c031eb49c9448f0798aea81b698279a0c3dc3e49fbfc4b953';
const EXPECTED_BOX_BEFORE = '18a99320f3488fa18a04239715d8ee738065e65c3d4b2898522d6c3d4ead588c';
const EXPECTED_TRANSCRIPT_HASH = 'Z45M3E+2AGZ+LgeqL3zYFx0TsFI6PUv4X13ZQOXLUds=';
const EXPECTED_SESSION_ID = '4b5155649484c74290345670053136ff7965af29c5a7e958ad9b632bde727cd8';
const EXPECTED_MOBILE_KEY = 'e3d8abda6c155f99789685c180be68d10fcc5656a3001768ca2f13d37e40b761';
const EXPECTED_DESKTOP_KEY = 'f858a472280a377eb2d0146ef375917a9d1e2c66099c23e8f7e5b29640a8bbbd';
const READY_JSON = '{"type":"e2ee_ready","v":2,"desktopPublicKeyB64":"pOCSkrZRwni5dyxWn1+puxPZBrRqtoyd+dwrRAn4ogk=","clientNonceB64":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM=","desktopNonceB64":"BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ=","selection":{"framing":2,"payloadKinds":["text","binary"],"cipher":"aes-256-gcm"},"context":{"protocol":"orca-mobile-e2ee","initiator":"mobile","responder":"desktop","transport":"direct"}}';
const EXPECTED_AUTH_FRAME = 'S1ECAAAAAAAAAAAAT3R9LE6mcMotrnmuo+yaxARiY13ybGhrDjfoYuiDYJZjcNjznaO3Mhc/fGPhD2vJx8PaqfhleCrXZJJmIBjKtq7XjOt0+7ZQcLQM+nk0zJMY6YBfnlHGYvBHK3TaDpDIzICLEYuzVzqJaO+1pWPo2u5eZTtEcek4ue2c2EcMyMmWzgQvbAy3Jbd5DPy0++o=';
const EXPECTED_TEXT_FRAME_0 = 'S1ECAAAAAAAAAAAAnqz3gcAEc0a5hAe09GVy0QRifkCgM2gjXDH3Nq/wI45ybJKw2/evKlZnP2PmHSvdwcWRpA==';
const EXPECTED_BIN_FRAME_1 = 'S1ECAQAAAAAAAAABUWy2s3Ewd00L3EfUmG7wUKqJIsDpYg==';
const EXPECTED_DESKTOP_REPLY_0 = 'S1ECAgAAAAAAAAAAOZHDlxjjIHmFatDdSu3X7XI5cR1v/66bBERy1bbR1oc1HVayuyTipiCLKgoAODGTC+iVJPsnoJlbOipm25Rfsyo2hw==';
const EXPECTED_REPLY_JSON = '{"id":"rpc-1","ok":true,"result":{"hello":"world"}}';

export function runSelfTests(): SelfTestResult[] {
  const results: SelfTestResult[] = [];

  const shaResult = toHex(sha256(utf8Encode('abc')));
  results.push({
    name: 'sha256',
    passed: shaResult === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    detail: shaResult
  });

  const rfcIkm = new Uint8Array(22);
  rfcIkm.fill(0x0b);
  const rfcSalt = fromHex('000102030405060708090a0b0c');
  const rfcInfo = fromHex('f0f1f2f3f4f5f6f7f8f9');
  if (rfcSalt !== null && rfcInfo !== null) {
    const rfcOk = hkdfSha256(rfcIkm, rfcSalt, rfcInfo, 42);
    results.push({
      name: 'hkdf-rfc5869',
      passed:
        toHex(rfcOk) ===
        '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
      detail: toHex(rfcOk)
    });
  } else {
    results.push({ name: 'hkdf-rfc5869', passed: false, detail: 'hex decode failed' });
  }

  const helloBytes = utf8Encode('hello world');
  const helloB64 = encodeBase64(helloBytes);
  const decoded = decodeBase64(helloB64);
  const roundTrip = decoded !== null && toHex(decoded) === toHex(helloBytes);
  results.push({ name: 'base64', passed: roundTrip, detail: helloB64 });

  const badB64 = decodeBase64('a===') === null && decodeBase64('AB==') === null;
  results.push({ name: 'base64-strict', passed: badB64, detail: badB64 ? 'rejects malformed' : 'accepted malformed' });

  const clientSk = decodeBase64(CLIENT_SK_B64);
  const clientPk = decodeBase64(CLIENT_PK_B64);
  const desktopPk = decodeBase64(DESKTOP_PK_B64);
  const clientNonce = decodeBase64(CLIENT_NONCE_B64);
  const desktopNonce = decodeBase64(DESKTOP_NONCE_B64);
  if (
    clientSk === null ||
    clientPk === null ||
    desktopPk === null ||
    clientNonce === null ||
    desktopNonce === null
  ) {
    results.push({ name: 'vectors', passed: false, detail: 'vector decode failed' });
    return results;
  }

  try {
    const keyPair = importX25519KeyPair(clientSk, clientPk);
    const rawShared = x25519RawSharedSecret(keyPair, desktopPk);
    results.push({
      name: 'x25519-raw',
      passed: toHex(rawShared) === EXPECTED_RAW_SHARED,
      detail: toHex(rawShared)
    });
    const boxShared = hsalsa20(rawShared);
    results.push({
      name: 'hsalsa20',
      passed: toHex(boxShared) === EXPECTED_BOX_BEFORE,
      detail: toHex(boxShared)
    });

    const scheduleKey = fromHex(EXPECTED_MOBILE_KEY);
    const desktopKey = fromHex(EXPECTED_DESKTOP_KEY);
    const sessionId = fromHex(EXPECTED_SESSION_ID);
    if (scheduleKey === null || desktopKey === null || sessionId === null) {
      results.push({ name: 'frame-vectors', passed: false, detail: 'hex decode failed' });
      return results;
    }
    const textFrame = sealE2EEV2Frame(
      utf8Encode('{"id":"rpc-1","method":"status.get"}'),
      scheduleKey,
      sessionId,
      true,
      true,
      0
    );
    results.push({
      name: 'seal-text-frame',
      passed: encodeBase64(textFrame) === EXPECTED_TEXT_FRAME_0,
      detail: encodeBase64(textFrame)
    });
    const openedText = openE2EEV2Frame(textFrame, scheduleKey, sessionId, true, true, 0);
    results.push({
      name: 'open-text-frame',
      passed:
        openedText !== null &&
        utf8Decode(openedText) === '{"id":"rpc-1","method":"status.get"}',
      detail: openedText === null ? 'null' : utf8Decode(openedText)
    });
    const binPayload = new Uint8Array([0, 1, 2, 3, 250, 255]);
    const binFrame = sealE2EEV2Frame(binPayload, scheduleKey, sessionId, true, false, 1);
    results.push({
      name: 'seal-binary-frame',
      passed: encodeBase64(binFrame) === EXPECTED_BIN_FRAME_1,
      detail: encodeBase64(binFrame)
    });
    const openedBin = openE2EEV2Frame(binFrame, scheduleKey, sessionId, true, false, 1);
    results.push({
      name: 'open-binary-frame',
      passed: openedBin !== null && toHex(openedBin) === '00010203faff',
      detail: openedBin === null ? 'null' : toHex(openedBin)
    });

    const session = E2EEV2ClientSession.create(DESKTOP_PK_B64, 'direct', undefined, {
      keyPair: { secretKey: clientSk, publicKey: clientPk },
      clientNonce: clientNonce
    });
    const verdict = session.classifyReady(READY_JSON);
    results.push({
      name: 'handshake',
      passed: verdict === 'accepted',
      detail: verdict === 'accepted' ? verdict : verdict + ' (' + session.lastDiagnostic + ')'
    });
    if (verdict === 'accepted') {
      results.push({
        name: 'transcript-hash',
        passed: session.transcriptHashB64 === EXPECTED_TRANSCRIPT_HASH,
        detail: session.transcriptHashB64
      });
      const authFrame = session.sealAuthToken('mock-device-token');
      results.push({
        name: 'auth-frame',
        passed: authFrame === EXPECTED_AUTH_FRAME,
        detail: authFrame
      });
      const replyPlain = session.openText(EXPECTED_DESKTOP_REPLY_0);
      results.push({
        name: 'open-desktop-reply',
        passed: replyPlain === EXPECTED_REPLY_JSON,
        detail: replyPlain === null ? 'null' : replyPlain
      });
      const nextText = session.sealText('ping');
      const roundTripPlain = session.openText(encodeBase64(new Uint8Array(0)));
      results.push({
        name: 'seal-next-text',
        passed: nextText.length > 0 && roundTripPlain === null,
        detail: nextText.length.toString()
      });
    }

    const wrongKey = new Uint8Array(32);
    wrongKey.fill(9);
    const wrongKeySession = E2EEV2ClientSession.create(encodeBase64(wrongKey), 'direct', undefined, {
        keyPair: { secretKey: clientSk, publicKey: clientPk },
        clientNonce: clientNonce
      });
    results.push({
      name: 'host-key-mismatch',
      passed: wrongKeySession.classifyReady(READY_JSON) === 'host_key_mismatch',
      detail: 'pinned key check'
    });

    const generated = generateX25519KeyPair();
    const generatedPeer = generateX25519KeyPair();
    const sharedA = x25519RawSharedSecret(generated, generatedPeer.publicKey);
    const sharedB = x25519RawSharedSecret(generatedPeer, generated.publicKey);
    results.push({
      name: 'x25519-generate',
      passed:
        generated.publicKey.length === 32 &&
        generatedPeer.publicKey.length === 32 &&
        toHex(sharedA) === toHex(sharedB),
      detail: toHex(sharedA).slice(0, 16)
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({ name: 'exception', passed: false, detail: message });
  }

  return results;
}

export function formatSelfTestResults(results: SelfTestResult[]): string {
  let output = '';
  let passed = 0;
  for (let index = 0; index < results.length; index++) {
    const result = results[index];
    if (result.passed) {
      passed += 1;
    }
    output += `${result.passed ? 'PASS' : 'FAIL'} ${result.name}${result.passed ? '' : ' :: ' + result.detail}\n`;
  }
  output += `${passed}/${results.length} passed`;
  return output;
}
