import { describe, expect, it, vi } from 'vitest'
import { startPreProfilePairing } from './pre-profile-pairing-coordinator'
import { pairingRelay } from '../test-support/rpc-recording/fixtures/relay-pairing-fixtures'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => new Uint8Array(length).fill(7)
}))
vi.mock('expo-constants', () => ({ default: {} }))
vi.mock('../host-credentials/pairing-keychain', () => ({
  deletePairingKeychainItem: vi.fn(),
  readPairingKeychainItem: vi.fn(),
  writePairingKeychainItem: vi.fn()
}))

function pairOver(endpoint: string) {
  const connectDirect = vi.fn(() => {
    throw new Error('direct dial')
  })
  const connectRelay = vi.fn(() => {
    throw new Error('relay dial')
  })
  const attempt = startPreProfilePairing({
    offer: {
      v: 2,
      endpoint,
      deviceToken: 'device-token-1',
      publicKeyB64: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
      relay: pairingRelay()
    },
    timeoutMs: 5_000,
    dependencies: {
      connectDirect,
      connectRelay,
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
  return { attempt, connectDirect }
}

describe('Relay pairing direct candidate', () => {
  it('never dials a loopback endpoint from the phone, but still dials a LAN one', async () => {
    const loopback = pairOver('ws://127.0.0.1:6800')
    await loopback.attempt.result.catch(() => undefined)
    loopback.attempt.dispose()
    expect(loopback.connectDirect).not.toHaveBeenCalled()

    const lan = pairOver('ws://192.168.1.10:6800')
    await lan.attempt.result.catch(() => undefined)
    lan.attempt.dispose()
    expect(lan.connectDirect).toHaveBeenCalledTimes(1)
  })
})
