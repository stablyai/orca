import { randomBytes } from 'node:crypto'
import nacl from 'tweetnacl'
import type { RelayHostChallenge } from '../control-channel/relay-host-proof'

const encoder = new TextEncoder()
const HOST_PROOF_DOMAIN = 'orca-relay-host-proof/v1'
const CHALLENGE_DOMAIN = 'orca-relay-host-challenge/v1'

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

function uint32(value: number): Uint8Array {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, false)
  return bytes
}

function uint64(value: number): Uint8Array {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), false)
  return bytes
}

function field(name: string, value: Uint8Array): Uint8Array {
  const encodedName = encoder.encode(name)
  return concat([uint32(encodedName.byteLength), encodedName, uint32(value.byteLength), value])
}

function text(value: string): Uint8Array {
  return encoder.encode(value)
}

function buildTranscript(input: {
  origin: string
  relayKey: Uint8Array
  nonce: Uint8Array
  challengeId: string
  issuedAt: number
  expiresAt: number
  relayHostId: string
  hostKey: Uint8Array
  userId?: string
  profileId?: string
  organizationId?: string
  assignmentEpoch?: number
  previousGeneration?: number
  resumeRequested?: boolean
}): Uint8Array {
  return concat([
    field('protocol', text(HOST_PROOF_DOMAIN)),
    field('version', new Uint8Array([1])),
    field('relayOrigin', text(input.origin)),
    field('relayEphemeralPublicKey', input.relayKey),
    field('challengeNonce', input.nonce),
    field('challengeId', text(input.challengeId)),
    field('issuedAt', uint64(input.issuedAt)),
    field('expiresAt', uint64(input.expiresAt)),
    field('userId', text(input.userId ?? 'user-1')),
    field('profileId', text(input.profileId ?? 'profile-1')),
    field('organizationId', text(input.organizationId ?? 'org-1')),
    field('relayHostId', text(input.relayHostId)),
    field('hostPublicKey', input.hostKey),
    field('assignmentEpoch', uint64(input.assignmentEpoch ?? 3)),
    field(
      'previousGeneration',
      input.previousGeneration === undefined ? new Uint8Array() : uint64(input.previousGeneration)
    ),
    field('resumeRequested', new Uint8Array([input.resumeRequested ? 1 : 0]))
  ])
}

/** The challenge a relay seals to one host key. */
export function sealRelayHostChallenge(
  input: Omit<Parameters<typeof buildTranscript>[0], 'relayKey' | 'nonce'>
): RelayHostChallenge {
  const relayKeys = nacl.box.keyPair()
  const nonce = randomBytes(24)
  const transcript = buildTranscript({ ...input, relayKey: relayKeys.publicKey, nonce })
  const plaintext = concat([
    text(`${CHALLENGE_DOMAIN}\0`),
    uint32(transcript.byteLength),
    transcript,
    randomBytes(32)
  ])
  return {
    challengeId: input.challengeId,
    relayEphemeralPublicKeyB64: Buffer.from(relayKeys.publicKey).toString('base64'),
    nonceB64: nonce.toString('base64'),
    ciphertextB64: Buffer.from(
      nacl.box(plaintext, nonce, input.hostKey, relayKeys.secretKey)
    ).toString('base64'),
    expiresAt: input.expiresAt
  }
}
