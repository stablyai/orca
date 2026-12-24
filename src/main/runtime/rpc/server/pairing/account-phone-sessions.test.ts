import { afterEach, expect, it, vi } from 'vitest'
import type { AuthenticatedMobileSocket } from '../../mobile/mobile-socket-wiring'
import { AccountPhoneSessions } from './account-phone-sessions'

afterEach(() => vi.useRealTimers())

it('runs its check only while a phone opened by sign-in is connected', () => {
  vi.useFakeTimers()
  const socket = (deviceId: string): AuthenticatedMobileSocket =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the device's id is read.
    ({ device: { deviceId } }) as AuthenticatedMobileSocket
  const open = new Set<AuthenticatedMobileSocket>()
  const sessions = new AccountPhoneSessions({
    phoneOf: (deviceId) =>
      deviceId === 'signed-in' ? { accountId: 'ada', sessionId: 's', phoneKey: 'k' } : undefined,
    closeSockets: (ended) => open.forEach((each) => ended(each) && open.delete(each)),
    access: () => null,
    check: async () => 'bad_pass',
    devices: () => [],
    revoke: () => true
  })
  const connect = (deviceId: string) => {
    const connected = socket(deviceId)
    open.add(connected)
    sessions.connected(connected)
    return connected
  }

  connect('qr')
  expect(vi.getTimerCount()).toBe(0)
  sessions.extend({ sessionId: 's', until: Date.now() + 60 * 60_000 })
  const phone = connect('signed-in')
  connect('signed-in')
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(60_000)
  expect(open.size).toBe(3)
  expect(vi.getTimerCount()).toBe(1)

  open.clear()
  connect('qr')
  vi.advanceTimersByTime(30_000)
  expect(vi.getTimerCount()).toBe(0)
  open.add(phone)
  sessions.connected(phone)
  expect(vi.getTimerCount()).toBe(1)
})
