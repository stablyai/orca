import {
  concatBytes,
  decodeCanonicalBase64,
  encodeBase64,
  equalBytes,
  utf8Decode,
  utf8Encode,
  uint32BE,
  writeUint64BE
} from '../util/bytes';
import {
  hsalsa20,
  openAes256Gcm,
  randomBytes,
  sealAes256Gcm,
  sha256,
  hkdfSha256,
  x25519RawSharedSecret,
  X25519KeyPair,
  generateX25519KeyPair,
  importX25519KeyPair
} from './crypto';

export const E2EE_SESSION_KEY_BYTES = 32;
export const E2EE_SESSION_ID_BYTES = 32;
export const E2EE_HEADER_BYTES = 42;
export const E2EE_AES_GCM_IV_BYTES = 12;
export const E2EE_AES_GCM_TAG_BYTES = 16;

export type E2EEV2Cipher = 'aes-256-gcm';
export type E2EEV2Transport = 'direct' | 'relay';
export type E2EEReadyVerdict = 'accepted' | 'host_key_mismatch' | 'unexpected';
export type E2EEAuthReplyKind = 'authenticated' | 'rejected' | 'invalid';

export interface E2EEKeyPairMaterial {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}

export interface E2EEV2SessionOptions {
  keyPair?: E2EEKeyPairMaterial;
  clientNonce?: Uint8Array;
}

export interface E2EEKeySchedule {
  mobileToDesktopKey: Uint8Array;
  desktopToMobileKey: Uint8Array;
  sessionId: Uint8Array;
  transcriptHash: Uint8Array;
}

interface E2EEV2Context {
  protocol: string;
  initiator: string;
  responder: string;
  transport: string;
  relayHostId?: string;
}

interface E2EEV2HelloCapabilities {
  framing: number[];
  payloadKinds: string[];
  ciphers?: string[];
}

interface E2EEV2Hello {
  type: string;
  v: number;
  clientPublicKeyB64: string;
  clientNonceB64: string;
  capabilities: E2EEV2HelloCapabilities;
  context: E2EEV2Context;
}

interface E2EEV2ReadySelection {
  framing?: number;
  payloadKinds?: string[];
  cipher?: string;
}

interface E2EEV2Ready {
  type?: string;
  v?: number;
  desktopPublicKeyB64?: string;
  clientNonceB64?: string;
  desktopNonceB64?: string;
  selection?: E2EEV2ReadySelection;
  context?: E2EEV2Context;
}

interface E2EEV2AuthReply {
  type?: string;
  v?: number;
  transcriptHashB64?: string;
  error?: E2EEV2AuthError;
}

interface E2EEV2AuthError {
  code?: string;
  message?: string;
  deviceId?: string;
}

interface E2EEV2AuthPayload {
  type: string;
  v: number;
  transcriptHashB64: string;
  deviceToken: string;
}

const SALT_LABEL = 'orca-mobile-e2ee/v2/salt\0';
const INFO_LABEL = 'orca-mobile-e2ee/v2/session\0';
const TRANSCRIPT_DOMAIN = 'orca-mobile-e2ee/v2/transcript';
const PROTOCOL_NAME = 'orca-mobile-e2ee';
let encodeTranscriptStage = 'start';

function uint32Field(value: number): Uint8Array {
  return uint32BE(value);
}

function numberList(values: number[]): Uint8Array {
  const parts: Uint8Array[] = [uint32BE(values.length)];
  for (let index = 0; index < values.length; index++) {
    parts.push(uint32BE(values[index]));
  }
  return concatBytes(parts);
}

function stringList(values: string[]): Uint8Array {
  const parts: Uint8Array[] = [uint32BE(values.length)];
  for (let index = 0; index < values.length; index++) {
    const encoded = utf8Encode(values[index]);
    parts.push(uint32BE(encoded.length));
    parts.push(encoded);
  }
  return concatBytes(parts);
}

function transcriptField(name: string, value: Uint8Array): Uint8Array {
  const encodedName = utf8Encode(name);
  return concatBytes([uint32BE(encodedName.length), encodedName, uint32BE(value.length), value]);
}

function contextFields(prefix: string, context: E2EEV2Context): Uint8Array[] {
  return [
    transcriptField(`${prefix}.context.protocol`, utf8Encode(context.protocol)),
    transcriptField(`${prefix}.context.initiator`, utf8Encode(context.initiator)),
    transcriptField(`${prefix}.context.responder`, utf8Encode(context.responder)),
    transcriptField(`${prefix}.context.transport`, utf8Encode(context.transport)),
    transcriptField(`${prefix}.context.relay-host-id`, utf8Encode(context.relayHostId ?? ''))
  ];
}

function encodeTranscript(
  hello: E2EEV2Hello,
  ready: E2EEV2Ready,
  clientPublicKey: Uint8Array,
  desktopPublicKey: Uint8Array,
  clientNonce: Uint8Array,
  desktopNonce: Uint8Array
): Uint8Array {
  encodeTranscriptStage = 'base';
  const fields: Uint8Array[] = [
    transcriptField('domain', utf8Encode(TRANSCRIPT_DOMAIN)),
    transcriptField('mobile-to-desktop.type', utf8Encode(hello.type)),
    transcriptField('mobile-to-desktop.version', uint32BE(hello.v)),
    transcriptField('mobile-to-desktop.client-public-key', clientPublicKey),
    transcriptField('mobile-to-desktop.client-nonce', clientNonce),
    transcriptField('mobile-to-desktop.capabilities.framing', numberList(hello.capabilities.framing)),
    transcriptField(
      'mobile-to-desktop.capabilities.payload-kinds',
      stringList(hello.capabilities.payloadKinds)
    )
  ];
  if (hello.capabilities.ciphers !== undefined) {
    encodeTranscriptStage = 'hello-ciphers';
    fields.push(
      transcriptField(
        'mobile-to-desktop.capabilities.ciphers',
        stringList(hello.capabilities.ciphers)
      )
    );
  }
  encodeTranscriptStage = 'hello-context';
  const helloContext = contextFields('mobile-to-desktop', hello.context);
  for (let index = 0; index < helloContext.length; index++) {
    fields.push(helloContext[index]);
  }
  const selection = ready.selection;
  if (selection === undefined) {
    throw new Error('Missing selection in E2EE ready');
  }
  encodeTranscriptStage = 'ready-fields';
  fields.push(
    transcriptField('desktop-to-mobile.type', utf8Encode(ready.type ?? '')),
    transcriptField('desktop-to-mobile.version', uint32BE(ready.v ?? 0)),
    transcriptField('desktop-to-mobile.desktop-public-key', desktopPublicKey),
    transcriptField('desktop-to-mobile.client-nonce-echo', clientNonce),
    transcriptField('desktop-to-mobile.desktop-nonce', desktopNonce),
    transcriptField('desktop-to-mobile.selection.framing', uint32BE(selection.framing ?? 0)),
    transcriptField(
      'desktop-to-mobile.selection.payload-kinds',
      stringList(selection.payloadKinds ?? [])
    )
  );
  encodeTranscriptStage = 'ready-cipher';
  if (selection.cipher !== undefined && selection.cipher.length > 0) {
    fields.push(
      transcriptField('desktop-to-mobile.selection.cipher', utf8Encode(selection.cipher))
    );
  }
  encodeTranscriptStage = 'ready-context';
  const readyContext = contextFields('desktop-to-mobile', ready.context ?? hello.context);
  for (let index = 0; index < readyContext.length; index++) {
    fields.push(readyContext[index]);
  }
  encodeTranscriptStage = 'concat';
  return concatBytes(fields);
}

export function deriveE2EEV2KeySchedule(
  sharedSecret: Uint8Array,
  transcript: Uint8Array,
  clientNonce: Uint8Array,
  desktopNonce: Uint8Array
): E2EEKeySchedule {
  if (sharedSecret.length !== 32 || clientNonce.length !== 32 || desktopNonce.length !== 32) {
    throw new Error('Invalid E2EE v2 key schedule input length');
  }
  const transcriptHash = sha256(transcript);
  const salt = sha256(concatBytes([utf8Encode(SALT_LABEL), clientNonce, desktopNonce]));
  const info = concatBytes([utf8Encode(INFO_LABEL), transcriptHash]);
  const expanded = hkdfSha256(sharedSecret, salt, info, 96);
  return {
    mobileToDesktopKey: expanded.slice(0, 32),
    desktopToMobileKey: expanded.slice(32, 64),
    sessionId: expanded.slice(64, 96),
    transcriptHash: transcriptHash
  };
}

function directionByte(toDesktop: boolean): number {
  return toDesktop ? 0 : 1;
}

function payloadKindByte(isText: boolean): number {
  return isText ? 0 : 1;
}

function encodeHeader(
  sessionId: Uint8Array,
  toDesktop: boolean,
  isText: boolean,
  counter: number
): Uint8Array {
  const header = new Uint8Array(E2EE_HEADER_BYTES);
  header.set(sessionId, 0);
  header[32] = directionByte(toDesktop);
  header[33] = payloadKindByte(isText);
  writeUint64BE(header, 34, counter);
  return header;
}

function encodeIv(
  sessionId: Uint8Array,
  toDesktop: boolean,
  isText: boolean,
  counter: number
): Uint8Array {
  const iv = new Uint8Array(E2EE_AES_GCM_IV_BYTES);
  iv[0] = sessionId[0];
  iv[1] = sessionId[1];
  iv[2] = 2;
  iv[3] = (directionByte(toDesktop) << 1) | payloadKindByte(isText);
  writeUint64BE(iv, 4, counter);
  return iv;
}

export function sealE2EEV2Frame(
  payload: Uint8Array,
  key: Uint8Array,
  sessionId: Uint8Array,
  toDesktop: boolean,
  isText: boolean,
  counter: number
): Uint8Array {
  if (key.length !== 32 || sessionId.length !== 32) {
    throw new Error('Invalid E2EE v2 frame key material');
  }
  const iv = encodeIv(sessionId, toDesktop, isText, counter);
  const header = encodeHeader(sessionId, toDesktop, isText, counter);
  return sealAes256Gcm(payload, iv, key, header);
}

export function openE2EEV2Frame(
  frame: Uint8Array,
  key: Uint8Array,
  sessionId: Uint8Array,
  toDesktop: boolean,
  isText: boolean,
  counter: number
): Uint8Array | null {
  if (key.length !== 32 || sessionId.length !== 32) {
    return null;
  }
  const iv = encodeIv(sessionId, toDesktop, isText, counter);
  const header = encodeHeader(sessionId, toDesktop, isText, counter);
  return openAes256Gcm(frame, iv, key, header);
}

export { hsalsa20 };

export class E2EEV2ClientSession {
  readonly hello: E2EEV2Hello;
  readonly helloText: string;
  private readonly clientKeyPair: X25519KeyPair;
  private readonly clientPublicKey: Uint8Array;
  private readonly clientNonce: Uint8Array;
  private readonly desktopPublicKey: Uint8Array;
  private readonly desktopPublicKeyB64: string;
  private schedule: E2EEKeySchedule | null = null;
  private transcriptHashB64Value: string | null = null;
  private outboundCounter: number = 0;
  private inboundCounter: number = 0;
  lastDiagnostic: string = '';

  private constructor(
    clientKeyPair: X25519KeyPair,
    clientPublicKey: Uint8Array,
    clientNonce: Uint8Array,
    desktopPublicKey: Uint8Array,
    desktopPublicKeyB64: string,
    transport: E2EEV2Transport,
    relayHostId?: string
  ) {
    this.clientKeyPair = clientKeyPair;
    this.clientPublicKey = clientPublicKey;
    this.clientNonce = clientNonce;
    this.desktopPublicKey = desktopPublicKey;
    this.desktopPublicKeyB64 = desktopPublicKeyB64;
    const context: E2EEV2Context = {
      protocol: PROTOCOL_NAME,
      initiator: 'mobile',
      responder: 'desktop',
      transport: transport
    };
    if (relayHostId !== undefined && relayHostId.length > 0) {
      context.relayHostId = relayHostId;
    }
    this.hello = {
      type: 'e2ee_hello',
      v: 2,
      clientPublicKeyB64: encodeBase64(clientPublicKey),
      clientNonceB64: encodeBase64(clientNonce),
      capabilities: {
        framing: [2],
        payloadKinds: ['text', 'binary'],
        ciphers: ['aes-256-gcm']
      },
      context: context
    };
    this.helloText = JSON.stringify(this.hello);
  }

  static create(
    desktopPublicKeyB64: string,
    transport: E2EEV2Transport,
    relayHostId?: string,
    options?: E2EEV2SessionOptions
  ): E2EEV2ClientSession {
    const desktopPublicKey = decodeCanonicalBase64(desktopPublicKeyB64);
    if (desktopPublicKey === null || desktopPublicKey.length !== 32) {
      throw new Error('Invalid pinned desktop public key');
    }
    let keyPair: X25519KeyPair;
    if (options?.keyPair !== undefined) {
      keyPair = importX25519KeyPair(options.keyPair.secretKey, options.keyPair.publicKey);
    } else {
      keyPair = generateX25519KeyPair();
    }
    const clientNonce = options?.clientNonce ?? randomBytes(32);
    if (clientNonce.length !== 32) {
      throw new Error('Invalid E2EE client nonce length');
    }
    return new E2EEV2ClientSession(
      keyPair,
      keyPair.publicKey,
      clientNonce,
      desktopPublicKey,
      desktopPublicKeyB64,
      transport,
      relayHostId
    );
  }

  get isReady(): boolean {
    return this.transcriptHashB64Value !== null;
  }

  get transcriptHashB64(): string {
    if (this.transcriptHashB64Value === null) {
      throw new Error('E2EE v2 ready has not been accepted');
    }
    return this.transcriptHashB64Value;
  }

  classifyReady(readyText: string): E2EEReadyVerdict {
    let ready: E2EEV2Ready;
    try {
      ready = JSON.parse(readyText) as E2EEV2Ready;
    } catch (error) {
      this.lastDiagnostic = 'json: ' + (error instanceof Error ? error.message : String(error));
      return 'unexpected';
    }
    if (ready === null || typeof ready !== 'object') {
      this.lastDiagnostic = 'not-object';
      return 'unexpected';
    }
    if (ready.type !== 'e2ee_ready' || ready.v !== 2) {
      this.lastDiagnostic = 'type/version: ' + ready.type + '/' + ready.v;
      return 'unexpected';
    }
    if (ready.clientNonceB64 !== this.hello.clientNonceB64) {
      this.lastDiagnostic = 'nonce echo mismatch: ' + ready.clientNonceB64 + ' vs ' + this.hello.clientNonceB64;
      return 'unexpected';
    }
    if (ready.selection === undefined || ready.selection.framing !== 2) {
      this.lastDiagnostic = 'selection';
      return 'unexpected';
    }
    if (
      ready.selection.payloadKinds === undefined ||
      ready.selection.payloadKinds.length !== 2 ||
      ready.selection.payloadKinds[0] !== 'text' ||
      ready.selection.payloadKinds[1] !== 'binary'
    ) {
      this.lastDiagnostic = 'payload kinds';
      return 'unexpected';
    }
    if (ready.selection.cipher !== 'aes-256-gcm') {
      this.lastDiagnostic = 'cipher: ' + ready.selection.cipher;
      return 'unexpected';
    }
    if (!this.contextMatches(ready.context)) {
      this.lastDiagnostic = 'context mismatch';
      return 'unexpected';
    }
    if (typeof ready.desktopPublicKeyB64 !== 'string' || typeof ready.desktopNonceB64 !== 'string') {
      this.lastDiagnostic = 'missing key/nonce';
      return 'unexpected';
    }
    const desktopPublicKey = decodeCanonicalBase64(ready.desktopPublicKeyB64);
    const desktopNonce = decodeCanonicalBase64(ready.desktopNonceB64);
    if (
      desktopPublicKey === null ||
      desktopPublicKey.length !== 32 ||
      desktopNonce === null ||
      desktopNonce.length !== 32
    ) {
      this.lastDiagnostic = 'key/nonce decode';
      return 'unexpected';
    }
    if (!equalBytes(desktopPublicKey, this.desktopPublicKey)) {
      this.lastDiagnostic = 'host key mismatch';
      return 'host_key_mismatch';
    }
    try {
      const rawSharedSecret = x25519RawSharedSecret(this.clientKeyPair, desktopPublicKey);
      const sharedSecret = hsalsa20(rawSharedSecret);
      let transcript: Uint8Array;
      try {
        transcript = encodeTranscript(
          this.hello,
          ready,
          this.clientPublicKey,
          desktopPublicKey,
          this.clientNonce,
          desktopNonce
        );
      } catch (error) {
        this.lastDiagnostic =
          'transcript@' +
          encodeTranscriptStage +
          ': ' +
          (error instanceof Error ? error.message : String(error));
        return 'unexpected';
      }
      const schedule = deriveE2EEV2KeySchedule(
        sharedSecret,
        transcript,
        this.clientNonce,
        desktopNonce
      );
      this.schedule = schedule;
      this.transcriptHashB64Value = encodeBase64(schedule.transcriptHash);
      this.outboundCounter = 0;
      this.inboundCounter = 0;
      this.lastDiagnostic = 'ok';
      return 'accepted';
    } catch (error) {
      this.lastDiagnostic = 'derive: ' + (error instanceof Error ? error.message : String(error));
      return 'unexpected';
    }
  }

  acceptReady(readyText: string): boolean {
    return this.classifyReady(readyText) === 'accepted';
  }

  sealText(plaintext: string): string {
    const frame = this.seal(utf8Encode(plaintext), true);
    return encodeBase64(frame);
  }

  openText(frameB64: string): string | null {
    const frame = decodeCanonicalBase64(frameB64);
    if (frame === null) {
      return null;
    }
    const plaintext = this.open(frame, true);
    if (plaintext === null) {
      return null;
    }
    try {
      return utf8Decode(plaintext);
    } catch {
      return null;
    }
  }

  sealBinary(plaintext: Uint8Array): Uint8Array {
    return this.seal(plaintext, false);
  }

  openBinary(frame: Uint8Array): Uint8Array | null {
    return this.open(frame, false);
  }

  sealAuthToken(deviceToken: string): string {
    if (this.transcriptHashB64Value === null) {
      throw new Error('E2EE v2 ready has not been accepted');
    }
    const payload: E2EEV2AuthPayload = {
      type: 'e2ee_auth',
      v: 2,
      transcriptHashB64: this.transcriptHashB64Value,
      deviceToken: deviceToken
    };
    return this.sealText(JSON.stringify(payload));
  }

  classifyAuthReply(plaintext: string): E2EEAuthReplyKind {
    let reply: E2EEV2AuthReply;
    try {
      reply = JSON.parse(plaintext) as E2EEV2AuthReply;
    } catch {
      return 'invalid';
    }
    if (reply === null || typeof reply !== 'object') {
      return 'invalid';
    }
    if (
      reply.type === 'e2ee_authenticated' &&
      reply.v === 2 &&
      reply.transcriptHashB64 === this.transcriptHashB64Value
    ) {
      return 'authenticated';
    }
    if (reply.type === 'e2ee_error') {
      return 'rejected';
    }
    return 'invalid';
  }

  private contextMatches(context: E2EEV2Context | undefined): boolean {
    if (context === undefined) {
      return false;
    }
    return (
      context.protocol === this.hello.context.protocol &&
      context.initiator === this.hello.context.initiator &&
      context.responder === this.hello.context.responder &&
      context.transport === this.hello.context.transport &&
      (context.relayHostId ?? '') === (this.hello.context.relayHostId ?? '')
    );
  }

  private seal(plaintext: Uint8Array, isText: boolean): Uint8Array {
    if (this.schedule === null) {
      throw new Error('E2EE v2 ready has not been accepted');
    }
    const frame = sealE2EEV2Frame(
      plaintext,
      this.schedule.mobileToDesktopKey,
      this.schedule.sessionId,
      true,
      isText,
      this.outboundCounter
    );
    this.outboundCounter += 1;
    return frame;
  }

  private open(frame: Uint8Array, isText: boolean): Uint8Array | null {
    if (this.schedule === null) {
      return null;
    }
    const plaintext = openE2EEV2Frame(
      frame,
      this.schedule.desktopToMobileKey,
      this.schedule.sessionId,
      false,
      isText,
      this.inboundCounter
    );
    if (plaintext !== null) {
      this.inboundCounter += 1;
    }
    return plaintext;
  }
}

export const DESKTOP_PUBLIC_KEY_B64 = 'pOCSkrZRwni5dyxWn1+puxPZBrRqtoyd+dwrRAn4ogk=';
