import { describe, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'
import { sealRelayHostChallenge } from '../testing/relay-host-challenge.test-fixture'
import { RelayServerClock } from '../director/relay-server-clock'
import {
  answerRelayHostChallenge,
  type RelayHostChallenge,
  type RelayHostProofContext
} from './relay-host-proof'

const CLOCK_SKEW_MS = 30_000

function buildChallengeFixture(options: {
  issuedAt: number
  expiresAt: number
  localNow: number
}): {
  challenge: RelayHostChallenge
  context: RelayHostProofContext
} {
  const hostKeys = nacl.box.keyPair()
  const origin = 'https://c2.relay.onorca.dev'
  const relayHostId = 'host-abc123'
  const challenge = sealRelayHostChallenge({
    origin,
    challengeId: 'challenge-skew',
    issuedAt: options.issuedAt,
    expiresAt: options.expiresAt,
    relayHostId,
    hostKey: hostKeys.publicKey
  })
  const context: RelayHostProofContext = {
    relayOrigin: origin,
    userId: 'user-1',
    profileId: 'profile-1',
    organizationId: 'org-1',
    relayHostId,
    hostPublicKey: hostKeys.publicKey,
    hostSecretKey: hostKeys.secretKey,
    assignmentEpoch: 3,
    resumeRequested: false,
    now: () => options.localNow
  }

  return { challenge, context }
}

describe('answerRelayHostChallenge clock skew (#10401)', () => {
  it('still rejects challenges outside the allowed skew window', () => {
    const serverNow = 1_700_000_000_000
    const issuedAt = serverNow
    const expiresAt = issuedAt + 10_000
    const localNowTooBehind = issuedAt - CLOCK_SKEW_MS - 1
    const behind = buildChallengeFixture({
      issuedAt,
      expiresAt,
      localNow: localNowTooBehind
    })
    expect(answerRelayHostChallenge(behind.challenge, behind.context)).toBeNull()

    const localNowTooAhead = expiresAt + CLOCK_SKEW_MS + 1
    const ahead = buildChallengeFixture({
      issuedAt,
      expiresAt,
      localNow: localNowTooAhead
    })
    expect(answerRelayHostChallenge(ahead.challenge, ahead.context)).toBeNull()
  })

  it('rejects a challenge that expires before it is issued', () => {
    const issuedAt = 1_700_000_000_000
    const expiresAt = issuedAt - 1
    const { challenge, context } = buildChallengeFixture({
      issuedAt,
      expiresAt,
      localNow: issuedAt
    })
    expect(answerRelayHostChallenge(challenge, context)).toBeNull()
  })

  // Security: a wrong local clock must not turn into answering any old challenge. Outage: token
  // renewal timed on a clock 20 min fast re-exchanges the token in a tight loop.
  it('judges a wrong local clock by server time, still refusing a challenge that is stale by it', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const serverNow = 1_700_000_000_000
    let localNow = serverNow + 20 * 60_000
    const clock = new RelayServerClock(() => localNow)
    clock.learn({ headers: new Headers({ date: new Date(serverNow).toUTCString() }) })
    const answer = (issuedAt: number, at: number) => {
      const { challenge, context } = buildChallengeFixture({
        issuedAt,
        expiresAt: issuedAt + 10_000,
        localNow: at
      })
      return answerRelayHostChallenge(challenge, { ...context, serverClock: clock })
    }

    expect(answer(serverNow - 45_000, localNow)).toBeNull()
    // A correct local clock is never overruled, and nothing has shown this one wrong yet.
    expect(clock.now()).toBe(localNow)

    expect(answer(serverNow, localNow)).not.toBeNull()
    expect(Math.abs(clock.now() - serverNow)).toBeLessThan(5_000)

    // A Linux sleep: the monotonic clock stood still, so server time must not be guessed from it.
    localNow += 60_000
    expect(answer(serverNow, localNow)).toBeNull()
    vi.restoreAllMocks()
  })
})
