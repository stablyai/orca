// Orca's own move must not take a project from a phone that only sees it through another computer,
// nor wait forever for a phone that is long gone.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import { DEVICE_REGISTRY_FILENAME } from '../../runtime/rpc/server/pairing/mobile-pairing-files'
import { PhoneHoldStart } from './wsl-move-phone-hold-start'
import { relayedPhoneHold, type RelayedPhoneRegistry } from './wsl-move-relayed-phones'

const DAY = 24 * 60 * 60_000
let dir: string
let holdStart: PhoneHoldStart
const hold = (registry: RelayedPhoneRegistry | null, now: number) =>
  relayedPhoneHold(registry, now, holdStart)
/** What the next launch finds. */
const relaunch = async (): Promise<void> => {
  await holdStart.settled()
  holdStart = new PhoneHoldStart(dir)
  await holdStart.loaded
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-relayed-phones-'))
  holdStart = new PhoneHoldStart(dir)
  await holdStart.loaded
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  removeTreeSync(dir)
})

function pairedDesktop(registry: DeviceRegistry) {
  const desktop = registry.addDevice('Desktop', 'runtime')
  registry.updateLastSeen(desktop.deviceId)
  return desktop
}

it('holds for a phone of another computer until it has been away a month', () => {
  const registry = new DeviceRegistry(dir)
  const [phone] = registry.upsertDelegatedMobileDevices(pairedDesktop(registry), [
    { phoneKey: 'phone', name: 'Pixel' }
  ])
  expect(hold(registry, phone.lastSeenAt + 29 * DAY)).toBe('relayed-phone')
  expect(hold(registry, phone.lastSeenAt + 31 * DAY)).toBeNull()
})

it('does not hold for paired computers, their own clients or phones paired directly', () => {
  const registry = new DeviceRegistry(dir)
  const direct = registry.addDevice('Direct phone', 'mobile')
  registry.updateLastSeen(direct.deviceId)
  registry.upsertDelegatedMobileDevices(pairedDesktop(registry), [
    { phoneKey: 'laptop', name: 'Laptop', scope: 'runtime' }
  ])
  expect(hold(registry, direct.pairedAt)).toBeNull()
})

it('does not hold for a phone whose computer is no longer paired', () => {
  const written = new DeviceRegistry(dir)
  const desktop = pairedDesktop(written)
  const [phone] = written.upsertDelegatedMobileDevices(desktop, [
    { phoneKey: 'phone', name: 'Pixel' }
  ])
  const rows = written.listDevices().filter((row) => row.deviceId !== desktop.deviceId)
  writeFileSync(join(dir, DEVICE_REGISTRY_FILENAME), JSON.stringify(rows))
  const registry = new DeviceRegistry(dir)
  expect(registry.getDevice(phone.deviceId)).not.toBeNull()
  expect(hold(registry, phone.lastSeenAt)).toBeNull()
})

it.each([
  ['are not loaded', () => null],
  [
    'cannot be read',
    () => {
      writeFileSync(join(dir, DEVICE_REGISTRY_FILENAME), '{')
      return new DeviceRegistry(dir)
    }
  ]
])('holds a month, over launches, while the paired devices %s', async (_name, read) => {
  expect(hold(read(), 0)).toBe('relayed-phone-unreadable')
  await relaunch()
  expect(hold(read(), 29 * DAY)).toBe('relayed-phone-unreadable')
  await relaunch()
  expect(hold(read(), 31 * DAY)).toBeNull()
  // Read once, the next time starts over.
  rmSync(join(dir, DEVICE_REGISTRY_FILENAME), { force: true })
  expect(hold(new DeviceRegistry(dir), 32 * DAY)).toBeNull()
  await relaunch()
  expect(hold(read(), 33 * DAY)).toBe('relayed-phone-unreadable')
})

it('holds a month for a phone dated by a clock that was ahead', async () => {
  const registry = new DeviceRegistry(dir)
  const [phone] = registry.upsertDelegatedMobileDevices(pairedDesktop(registry), [
    { phoneKey: 'phone', name: 'Pixel' }
  ])
  const now = phone.lastSeenAt - 400 * DAY
  expect(hold(registry, now)).toBe('relayed-phone')
  await relaunch()
  // Each launch asks before the pairing server has loaded the list.
  expect(hold(null, now + 29 * DAY)).toBe('relayed-phone-unreadable')
  expect(hold(registry, now + 29 * DAY)).toBe('relayed-phone')
  await relaunch()
  expect(hold(registry, now + 31 * DAY)).toBeNull()
})

it('holds on for a phone that signs in again after a clock that was ahead dated it', async () => {
  const start = Date.UTC(2030, 0, 1)
  vi.useFakeTimers({ toFake: ['Date'], now: start + 400 * DAY })
  const paired = new DeviceRegistry(dir)
  const [{ deviceId }] = paired.upsertDelegatedMobileDevices(pairedDesktop(paired), [
    { phoneKey: 'phone', name: 'Pixel' }
  ])
  paired.updateLastSeen(deviceId)
  for (const day of [0, 1, 15, 29]) {
    vi.setSystemTime(start + day * DAY)
    const registry = new DeviceRegistry(dir)
    expect(hold(registry, start + day * DAY)).toBe('relayed-phone')
    registry.updateLastSeenDeferred(deviceId)
    registry.flushPendingLastSeen()
    await relaunch()
  }
  vi.setSystemTime(start + 31 * DAY)
  expect(hold(new DeviceRegistry(dir), start + 31 * DAY)).toBe('relayed-phone')
  expect(hold(new DeviceRegistry(dir), start + 60 * DAY)).toBeNull()
})

it('keeps the start of a hold over launches on Windows', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  expect(hold(null, 0)).toBe('relayed-phone-unreadable')
  await relaunch()
  expect(hold(null, 31 * DAY)).toBeNull()
})

it('holds no longer than a month when the hold itself began under a clock that was ahead', () => {
  expect(hold(null, 500 * DAY)).toBe('relayed-phone-unreadable')
  expect(hold(null, 0)).toBe('relayed-phone-unreadable')
  expect(hold(null, 31 * DAY)).toBeNull()
})
