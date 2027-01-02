import {
  encodeText,
  encodeUint64,
  equalBytes,
  hostChallengeAckProof,
  openHostChallengeEnvelope,
  parseHostChallengeTranscript,
  readTranscriptUint64
} from '../../hosts/identity/host-challenge-envelope'
import type { RelayServerClock } from '../director/relay-server-clock'

const HOST_PROOF_TRANSCRIPT_DOMAIN = 'orca-relay-host-proof/v1'
const HOST_CHALLENGE_PLAINTEXT_DOMAIN = 'orca-relay-host-challenge/v1'
// Covers routine NTP drift without extending the signed challenge window.
const RELAY_HOST_PROOF_CLOCK_SKEW_MS = 30_000
const MAX_HOST_PROOF_CHALLENGE_WINDOW_MS = 10_000

export class RelayHostProofClockSkewError extends Error {
  constructor(readonly clockOffsetMs: number) {
    super(`invalid host challenge: clock_skew(offset=${clockOffsetMs}ms)`)
  }
}

/** Relay knows this account under another team than the one this connection was opened with. */
export class RelayHostProofTeamChangedError extends Error {
  constructor() {
    super('invalid host challenge: transcript:organizationId')
  }
}

export type RelayHostChallenge = {
  challengeId: string
  relayEphemeralPublicKeyB64: string
  nonceB64: string
  ciphertextB64: string
  expiresAt: number
}

export type RelayHostProofContext = {
  relayOrigin: string
  userId: string
  profileId: string
  organizationId: string
  relayHostId: string
  hostPublicKey: Uint8Array
  hostSecretKey: Uint8Array
  assignmentEpoch: number
  previousGeneration?: number
  resumeRequested: boolean
  now?: () => number
  /** Second opinion on freshness, asked only when the local clock rejects. */
  serverClock?: RelayServerClock
  onInvalid?: (reason: string, error?: Error) => void
}

function validateTranscript(
  transcript: Uint8Array,
  challenge: RelayHostChallenge,
  context: RelayHostProofContext,
  relayKey: Uint8Array,
  nonce: Uint8Array
): boolean {
  const fields = parseHostChallengeTranscript(transcript)
  if (!fields || fields.size !== 16) {
    context.onInvalid?.('transcript-structure')
    return false
  }
  const now = (context.now ?? Date.now)()
  const issuedAt = readTranscriptUint64(fields.get('issuedAt'))
  const expiresAt = readTranscriptUint64(fields.get('expiresAt'))
  const previousGeneration = fields.get('previousGeneration')
  const expectedPrevious =
    context.previousGeneration === undefined
      ? new Uint8Array()
      : encodeUint64(context.previousGeneration)
  const checks: [string, boolean][] = [
    ['issuedAt-readable', issuedAt !== null],
    ['issuedAt-before-expiry', issuedAt === null || issuedAt <= challenge.expiresAt],
    [
      `window(w=${issuedAt === null ? 'n/a' : challenge.expiresAt - issuedAt}ms)`,
      issuedAt === null || challenge.expiresAt - issuedAt <= MAX_HOST_PROOF_CHALLENGE_WINDOW_MS
    ],
    ['expiry-consistent', expiresAt === challenge.expiresAt],
    ['protocol', equalBytes(fields.get('protocol'), encodeText(HOST_PROOF_TRANSCRIPT_DOMAIN))],
    ['version', equalBytes(fields.get('version'), new Uint8Array([1]))],
    ['relayOrigin', equalBytes(fields.get('relayOrigin'), encodeText(context.relayOrigin))],
    ['relayEphemeralPublicKey', equalBytes(fields.get('relayEphemeralPublicKey'), relayKey)],
    ['challengeNonce', equalBytes(fields.get('challengeNonce'), nonce)],
    ['challengeId', equalBytes(fields.get('challengeId'), encodeText(challenge.challengeId))],
    ['userId', equalBytes(fields.get('userId'), encodeText(context.userId))],
    ['profileId', equalBytes(fields.get('profileId'), encodeText(context.profileId))],
    [
      'organizationId',
      equalBytes(fields.get('organizationId'), encodeText(context.organizationId))
    ],
    ['relayHostId', equalBytes(fields.get('relayHostId'), encodeText(context.relayHostId))],
    ['hostPublicKey', equalBytes(fields.get('hostPublicKey'), context.hostPublicKey)],
    [
      'assignmentEpoch',
      equalBytes(fields.get('assignmentEpoch'), encodeUint64(context.assignmentEpoch))
    ],
    ['previousGeneration', equalBytes(previousGeneration, expectedPrevious)],
    [
      'resumeRequested',
      equalBytes(fields.get('resumeRequested'), new Uint8Array([context.resumeRequested ? 1 : 0]))
    ]
  ]
  const failed = checks.filter(([, ok]) => !ok).map(([name]) => name)
  if (failed.length > 0 || issuedAt === null) {
    const teamChanged = failed.length === 1 && failed[0] === 'organizationId'
    context.onInvalid?.(
      `transcript:${failed.join('+')}`,
      teamChanged ? new RelayHostProofTeamChangedError() : undefined
    )
    return false
  }
  const isFresh = (at: number): boolean =>
    issuedAt - RELAY_HOST_PROOF_CLOCK_SKEW_MS <= at &&
    at - RELAY_HOST_PROOF_CLOCK_SKEW_MS <= challenge.expiresAt
  if (!isFresh(now) && !context.serverClock?.confirms(isFresh)) {
    // Diagnose time only after the transcript's identity and signed window pass.
    const error = new RelayHostProofClockSkewError(now - issuedAt)
    context.onInvalid?.(error.message, error)
    return false
  }
  return true
}

export function answerRelayHostChallenge(
  challenge: RelayHostChallenge,
  context: RelayHostProofContext
): string | null {
  const envelope = openHostChallengeEnvelope({
    peerEphemeralPublicKeyB64: challenge.relayEphemeralPublicKeyB64,
    nonceB64: challenge.nonceB64,
    ciphertextB64: challenge.ciphertextB64,
    hostSecretKey: context.hostSecretKey,
    plaintextDomain: HOST_CHALLENGE_PLAINTEXT_DOMAIN,
    onInvalid: context.onInvalid
  })
  if (
    !envelope ||
    !validateTranscript(
      envelope.transcript,
      challenge,
      context,
      envelope.peerEphemeralPublicKey,
      envelope.nonce
    )
  ) {
    return null
  }
  return hostChallengeAckProof({
    secret: envelope.secret,
    transcript: envelope.transcript,
    proofDomain: HOST_PROOF_TRANSCRIPT_DOMAIN
  })
}
