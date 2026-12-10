import nacl from 'tweetnacl'
import { describe, expect, it } from 'vitest'
import { DesktopMobileE2EEV2Session } from './mobile-e2ee-v2-desktop-session'
import {
  encodeMobileE2EEV2Transcript,
  validateMobileE2EEV2Handshake
} from '../../../../../shared/remote-runtime/e2ee/mobile-e2ee-v2-contract'
import { openMobileE2EEV2Frame } from '../../../../../shared/remote-runtime/e2ee/mobile-e2ee-v2-framing'
import { deriveSharedKey } from '../../../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import { deriveMobileE2EEV2KeySchedule } from '../../../../../shared/remote-runtime/e2ee/node/mobile-e2ee-v2-node-key-schedule'
import { NOBLE_MLKEM768 } from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-mlkem768'
import { PairedE2EEV2ClientSession } from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-v2-client-session'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'

const PRIMITIVES = { ...NODE_PAIRED_E2EE_PRIMITIVES, mlKem768: NOBLE_MLKEM768 }

function pair(options: { kem: boolean }) {
  const desktopKeys = nacl.box.keyPair()
  const client = PairedE2EEV2ClientSession.create({
    primitives: PRIMITIVES,
    desktopPublicKeyB64: Buffer.from(desktopKeys.publicKey).toString('base64'),
    transport: 'direct',
    ...(options.kem ? { kems: ['mlkem768-x25519'] as const } : {})
  })
  const createDesktop = (hello: unknown) =>
    DesktopMobileE2EEV2Session.create({
      hello,
      serverSecretKey: desktopKeys.secretKey,
      expectedContext: { transport: 'direct' }
    })
  return { client, createDesktop, desktopSecretKey: desktopKeys.secretKey }
}

describe('E2EE v2 hybrid ML-KEM-768 + X25519', () => {
  it('negotiates the hybrid KEM and both sides derive the same keys', () => {
    const { client, createDesktop } = pair({ kem: true })
    const desktop = createDesktop(JSON.parse(JSON.stringify(client.hello)))!
    expect(desktop.ready.selection.kem).toBe('mlkem768-x25519')
    expect(client.acceptReady(JSON.parse(JSON.stringify(desktop.ready)))).toBe(true)
    expect(client.transcriptHashB64).toBe(desktop.transcriptHashB64)
    expect(desktop.openText(client.sealText('ping'))).toBe('ping')
    expect(client.openText(desktop.sealText('pong'))).toBe('pong')
  })

  it('withholds hybrid keys from an attacker holding only the X25519 secret', () => {
    const { client, createDesktop, desktopSecretKey } = pair({ kem: true })
    const desktop = createDesktop(client.hello)!
    const handshake = validateMobileE2EEV2Handshake(client.hello, desktop.ready)!
    const classicalOnly = deriveMobileE2EEV2KeySchedule({
      sharedSecret: deriveSharedKey(desktopSecretKey, handshake.clientPublicKey),
      transcript: encodeMobileE2EEV2Transcript(handshake),
      clientNonce: handshake.clientNonce,
      desktopNonce: handshake.desktopNonce
    })
    const frame = desktop.sealBinary(new TextEncoder().encode('secret'))
    const open = (key: Uint8Array, sessionId: Uint8Array) =>
      openMobileE2EEV2Frame({
        frame,
        key,
        sessionId,
        direction: 'desktop-to-mobile',
        payloadKind: 'binary',
        expectedCounter: 0n,
        cipher: 'xsalsa20-poly1305'
      })
    expect(open(classicalOnly.desktopToMobileKey, classicalOnly.sessionId)).toBeNull()
    expect(client.acceptReady(desktop.ready)).toBe(true)
    expect(client.openBinary(frame)).toEqual(new TextEncoder().encode('secret'))
  })

  it('keeps classical v2 unchanged when no KEM is offered', () => {
    const { client, createDesktop } = pair({ kem: false })
    const desktop = createDesktop(client.hello)!
    expect('kemCiphertextB64' in desktop.ready).toBe(false)
    expect(client.acceptReady(desktop.ready)).toBe(true)
    expect(client.openText(desktop.sealText('pong'))).toBe('pong')
  })

  it('refuses a ready that strips the KEM the client offered', () => {
    const { client, createDesktop } = pair({ kem: true })
    const { clientKemPublicKeyB64: _key, ...strippedHello } = client.hello
    const { kems: _kems, ...capabilities } = client.hello.capabilities
    const desktop = createDesktop({ ...strippedHello, capabilities })!
    expect(client.acceptReady(desktop.ready)).toBe(false)
  })

  it('derives mismatched keys from a tampered KEM ciphertext', () => {
    const { client, createDesktop } = pair({ kem: true })
    const desktop = createDesktop(client.hello)!
    const cipherText = Buffer.from(desktop.ready.kemCiphertextB64!, 'base64')
    cipherText[0] ^= 1
    const tampered = { ...desktop.ready, kemCiphertextB64: cipherText.toString('base64') }
    expect(client.acceptReady(tampered)).toBe(true)
    expect(client.transcriptHashB64).not.toBe(desktop.transcriptHashB64)
    expect(client.openText(desktop.sealText('pong'))).toBeNull()
  })

  it('rejects a malformed ML-KEM public key', () => {
    const { client, createDesktop } = pair({ kem: true })
    const shortKey = Buffer.alloc(32).toString('base64')
    expect(createDesktop({ ...client.hello, clientKemPublicKeyB64: shortKey })).toBeNull()
  })
})
