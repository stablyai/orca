import { expect, it, vi } from 'vitest'
import { recoverMobileRelayPairing } from './mobile-relay-pairing-recovery'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo-crypto', () => ({}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0 }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery reads only the fields given here before it stops.
const part = (value: object) => value as never

// Without its try, a scan that broke off waits for the next start of the app.
it('takes up a scan that was saved while an older pairing, done already, was tidied away', async () => {
  const relay = { relayHostId: 'studio' }
  const done = (journalId: string) => ({
    loadJournal: async () => part({ metadata: { journalId, host: { id: 'host-1' }, relay } }),
    readCredentialBundle: async () => part({}),
    loadHosts: async () => part([{ id: 'host-1', relay }])
  })
  const older = recoverMobileRelayPairing(
    {
      ...done('older'),
      clearJournal: async () => {
        throw new Error('stale mobile relay pairing journal')
      }
    },
    'older'
  )
  const cleared: string[] = []
  const scan = recoverMobileRelayPairing({
    ...done('scan'),
    clearJournal: async (journalId) => void cleared.push(journalId)
  })
  expect(await scan).toBe('recovered')
  expect(cleared).toEqual(['scan'])
  expect(await older).toBe('none')
})
