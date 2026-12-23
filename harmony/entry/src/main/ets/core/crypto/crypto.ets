import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { concatBytes } from '../util/bytes';

const HSALSA20_SIGMA: Uint8Array = new Uint8Array([
  101, 120, 112, 97, 110, 100, 32, 51, 50, 45, 98, 121, 116, 101, 32, 107
]);
const X25519_SPKI_PREFIX: Uint8Array = new Uint8Array([
  48, 42, 48, 5, 6, 3, 43, 101, 110, 3, 33, 0
]);
const X25519_PKCS8_PREFIX: Uint8Array = new Uint8Array([
  48, 46, 2, 1, 0, 48, 5, 6, 3, 43, 101, 110, 4, 34, 4, 32
]);

export function randomBytes(length: number): Uint8Array {
  const random = cryptoFramework.createRandom();
  return random.generateRandomSync(length).data;
}

export function sha256(data: Uint8Array): Uint8Array {
  const md = cryptoFramework.createMd('SHA256');
  md.updateSync({ data: data });
  return md.digestSync().data;
}

export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number
): Uint8Array {
  const kdf = cryptoFramework.createKdf('HKDF|SHA256|EXTRACT_AND_EXPAND');
  const spec: cryptoFramework.HKDFSpec = {
    algName: 'HKDF',
    key: ikm,
    salt: salt,
    info: info,
    keySize: length
  };
  return kdf.generateSecretSync(spec).data;
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  );
}

function writeUint32LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

// NaCl box.before = HSalsa20(raw X25519 shared secret, zero nonce, sigma).
export function hsalsa20(rawSharedSecret: Uint8Array): Uint8Array {
  if (rawSharedSecret.length !== 32) {
    throw new Error(`Invalid X25519 shared secret length: ${rawSharedSecret.length}`);
  }
  const c = HSALSA20_SIGMA;
  const k = rawSharedSecret;
  const j0 = readUint32LE(c, 0);
  const j1 = readUint32LE(k, 0);
  const j2 = readUint32LE(k, 4);
  const j3 = readUint32LE(k, 8);
  const j4 = readUint32LE(k, 12);
  const j5 = readUint32LE(c, 4);
  const j6 = 0;
  const j7 = 0;
  const j8 = 0;
  const j9 = 0;
  const j10 = readUint32LE(c, 8);
  const j11 = readUint32LE(k, 16);
  const j12 = readUint32LE(k, 20);
  const j13 = readUint32LE(k, 24);
  const j14 = readUint32LE(k, 28);
  const j15 = readUint32LE(c, 12);

  let x0 = j0;
  let x1 = j1;
  let x2 = j2;
  let x3 = j3;
  let x4 = j4;
  let x5 = j5;
  let x6 = j6;
  let x7 = j7;
  let x8 = j8;
  let x9 = j9;
  let x10 = j10;
  let x11 = j11;
  let x12 = j12;
  let x13 = j13;
  let x14 = j14;
  let x15 = j15;
  let u = 0;

  for (let round = 0; round < 10; round++) {
    u = (x0 + x12) | 0;
    x4 ^= (u << 7) | (u >>> 25);
    u = (x4 + x0) | 0;
    x8 ^= (u << 9) | (u >>> 23);
    u = (x8 + x4) | 0;
    x12 ^= (u << 13) | (u >>> 19);
    u = (x12 + x8) | 0;
    x0 ^= (u << 18) | (u >>> 14);

    u = (x5 + x1) | 0;
    x9 ^= (u << 7) | (u >>> 25);
    u = (x9 + x5) | 0;
    x13 ^= (u << 9) | (u >>> 23);
    u = (x13 + x9) | 0;
    x1 ^= (u << 13) | (u >>> 19);
    u = (x1 + x13) | 0;
    x5 ^= (u << 18) | (u >>> 14);

    u = (x10 + x6) | 0;
    x14 ^= (u << 7) | (u >>> 25);
    u = (x14 + x10) | 0;
    x2 ^= (u << 9) | (u >>> 23);
    u = (x2 + x14) | 0;
    x6 ^= (u << 13) | (u >>> 19);
    u = (x6 + x2) | 0;
    x10 ^= (u << 18) | (u >>> 14);

    u = (x15 + x11) | 0;
    x3 ^= (u << 7) | (u >>> 25);
    u = (x3 + x15) | 0;
    x7 ^= (u << 9) | (u >>> 23);
    u = (x7 + x3) | 0;
    x11 ^= (u << 13) | (u >>> 19);
    u = (x11 + x7) | 0;
    x15 ^= (u << 18) | (u >>> 14);

    u = (x0 + x3) | 0;
    x1 ^= (u << 7) | (u >>> 25);
    u = (x1 + x0) | 0;
    x2 ^= (u << 9) | (u >>> 23);
    u = (x2 + x1) | 0;
    x3 ^= (u << 13) | (u >>> 19);
    u = (x3 + x2) | 0;
    x0 ^= (u << 18) | (u >>> 14);

    u = (x5 + x4) | 0;
    x6 ^= (u << 7) | (u >>> 25);
    u = (x6 + x5) | 0;
    x7 ^= (u << 9) | (u >>> 23);
    u = (x7 + x6) | 0;
    x4 ^= (u << 13) | (u >>> 19);
    u = (x4 + x7) | 0;
    x5 ^= (u << 18) | (u >>> 14);

    u = (x10 + x9) | 0;
    x11 ^= (u << 7) | (u >>> 25);
    u = (x11 + x10) | 0;
    x8 ^= (u << 9) | (u >>> 23);
    u = (x8 + x11) | 0;
    x9 ^= (u << 13) | (u >>> 19);
    u = (x9 + x8) | 0;
    x10 ^= (u << 18) | (u >>> 14);

    u = (x15 + x14) | 0;
    x12 ^= (u << 7) | (u >>> 25);
    u = (x12 + x15) | 0;
    x13 ^= (u << 9) | (u >>> 23);
    u = (x13 + x12) | 0;
    x14 ^= (u << 13) | (u >>> 19);
    u = (x14 + x13) | 0;
    x15 ^= (u << 18) | (u >>> 14);
  }

  const out = new Uint8Array(32);
  writeUint32LE(out, 0, x0);
  writeUint32LE(out, 4, x5);
  writeUint32LE(out, 8, x10);
  writeUint32LE(out, 12, x15);
  writeUint32LE(out, 16, x6);
  writeUint32LE(out, 20, x7);
  writeUint32LE(out, 24, x8);
  writeUint32LE(out, 28, x9);
  return out;
}

function withPrefix(prefix: Uint8Array, body: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(prefix.length + body.length);
  for (let index = 0; index < prefix.length; index++) {
    bytes[index] = prefix[index];
  }
  bytes.set(body, prefix.length);
  return bytes;
}

export class X25519KeyPair {
  readonly priKey: cryptoFramework.PriKey;
  readonly pubKey: cryptoFramework.PubKey;
  readonly publicKey: Uint8Array;

  constructor(priKey: cryptoFramework.PriKey, pubKey: cryptoFramework.PubKey, publicKey: Uint8Array) {
    this.priKey = priKey;
    this.pubKey = pubKey;
    this.publicKey = publicKey;
  }
}

function rawPublicKeyFromDer(der: Uint8Array): Uint8Array {
  if (der.length === 44) {
    for (let index = 0; index < X25519_SPKI_PREFIX.length; index++) {
      if (der[index] !== X25519_SPKI_PREFIX[index]) {
        break;
      }
      if (index === X25519_SPKI_PREFIX.length - 1) {
        return der.slice(X25519_SPKI_PREFIX.length);
      }
    }
  }
  if (der.length === 32) {
    return der;
  }
  throw new Error(`Unexpected X25519 public key encoding length: ${der.length}`);
}

export function generateX25519KeyPair(): X25519KeyPair {
  const generator = cryptoFramework.createAsyKeyGenerator('X25519');
  const pair = generator.generateKeyPairSync();
  const encoded = pair.pubKey.getEncoded().data;
  const publicKey = rawPublicKeyFromDer(encoded);
  return new X25519KeyPair(pair.priKey, pair.pubKey, publicKey);
}

export function importX25519KeyPair(secretKey: Uint8Array, publicKey: Uint8Array): X25519KeyPair {
  if (secretKey.length !== 32 || publicKey.length !== 32) {
    throw new Error('X25519 key material must be 32 bytes');
  }
  const generator = cryptoFramework.createAsyKeyGenerator('X25519');
  const pubDer = withPrefix(X25519_SPKI_PREFIX, publicKey);
  const priDer = withPrefix(X25519_PKCS8_PREFIX, secretKey);
  const pair = generator.convertKeySync({ data: pubDer }, { data: priDer });
  const exported = rawPublicKeyFromDer(pair.pubKey.getEncoded().data);
  return new X25519KeyPair(pair.priKey, pair.pubKey, exported);
}

export function importX25519PublicKey(publicKey: Uint8Array): cryptoFramework.PubKey {
  if (publicKey.length !== 32) {
    throw new Error('X25519 public key must be 32 bytes');
  }
  const generator = cryptoFramework.createAsyKeyGenerator('X25519');
  const pubDer = withPrefix(X25519_SPKI_PREFIX, publicKey);
  const pair = generator.convertKeySync({ data: pubDer }, null);
  return pair.pubKey;
}

export function x25519RawSharedSecret(keyPair: X25519KeyPair, peerPublicKey: Uint8Array): Uint8Array {
  const agreement = cryptoFramework.createKeyAgreement('X25519');
  const peer = importX25519PublicKey(peerPublicKey);
  return agreement.generateSecretSync(keyPair.priKey, peer).data;
}

export function x25519BoxSharedKey(keyPair: X25519KeyPair, peerPublicKey: Uint8Array): Uint8Array {
  return hsalsa20(x25519RawSharedSecret(keyPair, peerPublicKey));
}

function aesGcmKey(key: Uint8Array): cryptoFramework.SymKey {
  if (key.length !== 32) {
    throw new Error(`Invalid AES-256 key length: ${key.length}`);
  }
  const generator = cryptoFramework.createSymKeyGenerator('AES256');
  return generator.convertKeySync({ data: key });
}

// Returns [12-byte iv][16-byte tag][ciphertext], matching the shared E2EE v2 framing.
export function sealAes256Gcm(
  plaintext: Uint8Array,
  iv: Uint8Array,
  key: Uint8Array,
  aad: Uint8Array
): Uint8Array {
  const symKey = aesGcmKey(key);
  const params: cryptoFramework.GcmParamsSpec = {
    algName: 'GcmParamsSpec',
    iv: { data: iv },
    aad: { data: aad },
    authTag: { data: new Uint8Array(16) }
  };
  const cipher = cryptoFramework.createCipher('AES256|GCM');
  cipher.initSync(cryptoFramework.CryptoMode.ENCRYPT_MODE, symKey, params);
  let ciphertext = new Uint8Array(0);
  if (plaintext.length > 0) {
    ciphertext = cipher.updateSync({ data: plaintext }).data;
  }
  const tag = cipher.doFinalSync(null).data;
  if (tag.length !== 16) {
    throw new Error(`Unexpected AES-GCM tag length: ${tag.length}`);
  }
  return concatBytes([iv, tag, ciphertext]);
}

export function openAes256Gcm(
  frame: Uint8Array,
  iv: Uint8Array,
  key: Uint8Array,
  aad: Uint8Array
): Uint8Array | null {
  if (frame.length < 28) {
    return null;
  }
  for (let index = 0; index < 12; index++) {
    if (frame[index] !== iv[index]) {
      return null;
    }
  }
  const tag = frame.slice(12, 28);
  const ciphertext = frame.slice(28);
  try {
    const symKey = aesGcmKey(key);
    const params: cryptoFramework.GcmParamsSpec = {
      algName: 'GcmParamsSpec',
      iv: { data: iv },
      aad: { data: aad },
      authTag: { data: tag }
    };
    const cipher = cryptoFramework.createCipher('AES256|GCM');
    cipher.initSync(cryptoFramework.CryptoMode.DECRYPT_MODE, symKey, params);
    let plaintext = new Uint8Array(0);
    if (ciphertext.length > 0) {
      plaintext = cipher.updateSync({ data: ciphertext }).data;
    }
    cipher.doFinalSync(null);
    return plaintext;
  } catch {
    return null;
  }
}
