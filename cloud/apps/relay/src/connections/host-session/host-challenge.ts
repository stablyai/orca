import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  HostChallengeAckSchema,
  type HostHelloSchema
} from '@orca-cloud/relay-contract/control-messages'
import {
  buildHostChallengePlaintext,
  buildHostProofMacInput,
  buildHostProofTranscript
} from '@orca-cloud/relay-contract/host-proof-transcript'
import nacl from 'tweetnacl'
import type { RawData } from 'ws'
import type { RelayTokenClaims } from '../../authentication/relay-token-verifier.js'
import { framePayload } from './control-frames.js'

export type HostHello = ReturnType<(typeof HostHelloSchema)['parse']>

export const HOST_CHALLENGE_TTL_MS = 10_000

function decodeCanonicalBase64(value: string, bytes: number): Uint8Array | null {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return null
  }
  const decoded = Buffer.from(value, 'base64')
  return decoded.length === bytes && decoded.toString('base64') === value ? decoded : null
}

export function decodeHostPublicKey(hello: HostHello): Uint8Array | null {
  return decodeCanonicalBase64(hello.hostPublicKeyB64, 32)
}

export function relayHostIdOf(publicKey: Uint8Array): string {
  return createHash('sha256').update(publicKey).digest('base64url').slice(0, 16)
}

// Only the holder of the host's private key can open the secret and answer with its MAC.
export function createHostChallenge(input: {
  relayOrigin: string
  identity: RelayTokenClaims
  hello: HostHello
  hostPublicKey: Uint8Array
  resumeRequested: boolean
  now: () => number
}): { frame: object; isProvenBy: (raw: RawData, isBinary: boolean) => boolean } {
  const { identity, hello, hostPublicKey, now } = input
  const ephemeral = nacl.box.keyPair()
  const challengeNonce = randomBytes(nacl.box.nonceLength)
  const challengeSecret = randomBytes(32)
  const challengeId = randomUUID()
  const issuedAt = now()
  const expiresAt = issuedAt + HOST_CHALLENGE_TTL_MS
  const transcript = buildHostProofTranscript({
    relayOrigin: input.relayOrigin,
    relayEphemeralPublicKey: ephemeral.publicKey,
    challengeNonce,
    challengeId,
    issuedAt,
    expiresAt,
    userId: identity.sub,
    profileId: identity.prof,
    organizationId: identity.org ?? '',
    relayHostId: identity.relayHostId,
    hostPublicKey,
    assignmentEpoch: hello.assignmentEpoch,
    previousGeneration: hello.previousGeneration,
    resumeRequested: input.resumeRequested
  })
  const plaintext = buildHostChallengePlaintext(transcript, challengeSecret)
  const ciphertext = nacl.box(plaintext, challengeNonce, hostPublicKey, ephemeral.secretKey)
  const expectedProof = createHmac('sha256', challengeSecret)
    .update(buildHostProofMacInput(transcript))
    .digest()
  return {
    frame: {
      challengeId,
      relayEphemeralPublicKeyB64: Buffer.from(ephemeral.publicKey).toString('base64'),
      nonceB64: Buffer.from(challengeNonce).toString('base64'),
      ciphertextB64: Buffer.from(ciphertext).toString('base64'),
      expiresAt
    },
    isProvenBy: (raw, isBinary) => {
      const ack = isBinary
        ? null
        : HostChallengeAckSchema.safeParse(framePayload(raw, 'host-challenge-ack'))
      const proof = ack?.success ? decodeCanonicalBase64(ack.data.proofB64, 32) : null
      return (
        ack?.success === true &&
        ack.data.challengeId === challengeId &&
        proof !== null &&
        now() <= expiresAt &&
        timingSafeEqual(proof, expectedProof)
      )
    }
  }
}
