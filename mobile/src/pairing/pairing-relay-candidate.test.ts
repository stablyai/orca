import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayOuterError } from '#shared/remote-runtime/relay/client/relay-e2ee-link'
import { pairingRelay } from '../test-support/pairing-relay-fixture'
import type { connect } from '../transport/rpc/direct-rpc-connect'
import type { connectMobileRelayForPairing } from './mobile-relay-physical-client'
import { startPreProfilePairing } from './pre-profile-pairing-coordinator'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => new Uint8Array(length).fill(7),
  getRandomValues: <T extends Uint8Array>(array: T): T => array.fill(7)
}))
vi.mock('expo-constants', () => ({ default: {} }))
vi.mock('../host-credentials/pairing-keychain', () => ({
  deletePairingKeychainItem: vi.fn(),
  readPairingKeychainItem: vi.fn(),
  writePairingKeychainItem: vi.fn()
}))

const BUSY = new RelayOuterError(4429, true)

// One dial per outcome: an error the probe rejects with, or a host that answers.
function relayDials(outcomes: (RelayOuterError | 'answers')[]) {
  const dialedAt: number[] = []
  const start = Date.now()
  const connectRelay = vi.fn(() => {
    const outcome = outcomes[dialedAt.length] ?? BUSY
    dialedAt.push(Date.now() - start)
    return {
      sendRequest: async () => {
        if (outcome !== 'answers') {
          throw outcome
        }
        return { id: 'status', ok: true, result: {} }
      },
      close: () => {}
    }
  })
  return { connectRelay, dialedAt }
}

function pair(outcomes: (RelayOuterError | 'answers')[], timeoutMs = 25_000) {
  const { connectRelay, dialedAt } = relayDials(outcomes)
  const log: string[] = []
  const attempt = startPreProfilePairing({
    offer: {
      v: 2,
      endpoint: 'ws://169.254.10.2:6800',
      deviceToken: 'device-token-1',
      publicKeyB64: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
      relay: pairingRelay()
    },
    timeoutMs,
    connectOptions: { onLog: (entry) => log.push(entry.message) },
    dependencies: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a link-local endpoint is never dialed.
      connectDirect: vi.fn() as unknown as typeof connect,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the race only sends status.get and closes.
      connectRelay: connectRelay as unknown as typeof connectMobileRelayForPairing,
      resolveInviteDirector: async () => pairingRelay(),
      resolveHostIdentity: async () => ({ id: 'host-1', name: 'Fixture host' }),
      saveJournal: async () => {},
      updateJournal: async () => {},
      clearJournal: async () => {},
      releaseJournal: () => {},
      recoverPendingJournal: async () => {},
      platform: 'ios'
    }
  })
  const ended = attempt.result.then(
    () => 'paired',
    (error: unknown) => String(error)
  )
  return { attempt, ended, dialedAt, log }
}

describe('pairing over a busy invite', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('dials once more after the relay has rested the invite', async () => {
    const { attempt, dialedAt, log } = pair([BUSY, 'answers'])
    await vi.advanceTimersByTimeAsync(2_299)
    expect(dialedAt).toEqual([0])
    await vi.advanceTimersByTimeAsync(1)
    expect(dialedAt).toEqual([0, 2_300])
    expect(log).toContain('Pairing path selected')
    attempt.dispose()
  })

  it('follows the director when the later dial finds the computer on another cell', async () => {
    const moved = new RelayOuterError(4409, true)
    const { attempt, dialedAt, log } = pair([BUSY, moved, 'answers'])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(dialedAt).toHaveLength(3)
    expect(log).toContain('Pairing path selected')
    attempt.dispose()
  })

  it('gives up when the invite is still busy', async () => {
    const { ended, dialedAt } = pair([BUSY, BUSY, 'answers'])
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await ended).toContain('pairing paths both failed')
    expect(dialedAt).toHaveLength(2)
  })

  it.each([
    ['a refused invite', new RelayOuterError(4401, true), 'relay rejected the pairing code'],
    ['a 4429 close with no hello', new RelayOuterError(4429, false), 'pairing paths both failed']
  ])('does not dial again for %s', async (_case, error, reason) => {
    const { ended, dialedAt } = pair([error, 'answers'])
    await vi.advanceTimersByTimeAsync(0)
    expect(await ended).toContain(reason)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(dialedAt).toHaveLength(1)
  })

  it('ends the wait at once when pairing is cancelled or times out', async () => {
    const cancelled = pair([BUSY, 'answers'])
    await vi.advanceTimersByTimeAsync(1_000)
    cancelled.attempt.dispose()
    await cancelled.ended
    const late = pair([BUSY, 'answers'], 1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await late.ended).toContain('mobile pairing timed out')
    expect(vi.getTimerCount()).toBe(0)
    expect([cancelled.dialedAt, late.dialedAt]).toEqual([[0], [0]])
  })
})
