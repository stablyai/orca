import { describe, expect, it, vi } from 'vitest'
import { MAX_INVITE_TTL_MS } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { pairingRelay } from '../test-support/pairing-relay-fixture'
import { createMobileRelayPairingJournal } from './mobile-relay-pairing-journal'
import { recoverMobileRelayPairing } from './mobile-relay-pairing-recovery'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, NativeModules: {} }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1 }))

const CREATED_AT = 1_700_000_000_000
const ABANDON_GRACE_MS = 10 * 60 * 1000

describe('mobile relay pairing recovery retention cap', () => {
  it('caps uncommitted journal retention by local lastConnected on lagging clocks', async () => {
    const journal = createMobileRelayPairingJournal({
      offer: {
        v: 2,
        endpoint: 'ws://192.168.1.20:6768',
        deviceToken: 'device-token',
        publicKeyB64: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=',
        relay: { ...pairingRelay(), inviteExpiresAt: CREATED_AT + 70 * 60 * 1000 }
      },
      hostId: 'host-1',
      hostName: 'Work Mac',
      now: CREATED_AT,
      randomBytes: (length) => new Uint8Array(length).fill(1)
    })
    const clearJournal = vi.fn(async (_journalId: string) => {})
    const overrides = {
      platform: 'ios',
      loadJournal: async () => journal,
      clearJournal,
      readCredentialBundle: async () => null,
      loadHosts: async () => [],
      connectRelay: () => {
        throw new Error('network unreachable')
      }
    }

    const cap = CREATED_AT + MAX_INVITE_TTL_MS + ABANDON_GRACE_MS
    expect(await recoverMobileRelayPairing({ ...overrides, now: () => cap - 1 })).toBe('deferred')
    expect(clearJournal).not.toHaveBeenCalled()

    expect(await recoverMobileRelayPairing({ ...overrides, now: () => cap })).toBe('abandoned')
    expect(clearJournal).toHaveBeenCalledWith(journal.metadata.journalId)
  })
})
