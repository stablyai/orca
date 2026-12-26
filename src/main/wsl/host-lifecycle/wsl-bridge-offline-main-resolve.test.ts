import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { phoneHoldsWslMoves } from '../../ipc/wsl/wsl-move-phone-hold-at-launch'
import { initDataPath } from '../../persistence/loading-store/user-data-path'
import { resetWslBridgeOfflineForTests, wslBridgeOffline } from './wsl-bridge-offline'
import { resolveMainWslBridgeOffline } from './wsl-bridge-offline-main-resolve'
import { noteWslBridgeOfflineAtLaunch, wslBridgeOfflineState } from './wsl-bridge-offline-rollout'
import {
  noteWslMoveAutoMoveAtLaunch,
  resetWslMoveAutoMoveForTests
} from './wsl-move-auto-move-policy'

const DAY = 24 * 60 * 60_000
const NOW = 400 * DAY
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
let userData: string

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  userData = mkdtempSync(join(tmpdir(), 'orca-offline-hold-'))
  installFakeAppEnvironment({ getPath: () => userData })
  initDataPath()
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', platform)
  resetWslBridgeOfflineForTests()
  resetWslMoveAutoMoveForTests()
  rmSync(userData, { recursive: true, force: true })
})

const computer = { deviceId: 'computer', scope: 'runtime', pairedAt: 0, lastSeenAt: 0 }
const phone = (lastSeenAt: number) => ({
  deviceId: 'phone',
  scope: 'mobile',
  parentDeviceId: 'computer',
  pairedAt: 0,
  lastSeenAt
})

async function launch(): Promise<void> {
  noteWslMoveAutoMoveAtLaunch(100, true)
  noteWslBridgeOfflineAtLaunch({ percent: 100 })
  await resolveMainWslBridgeOffline(
    { getSettings: () => ({ experimentalWslHosts: true }) },
    {
      serveMode: false,
      phoneHoldsMoves: () => phoneHoldsWslMoves(userData)
    }
  )
}

// Such a phone holds Orca's own moves, so offline projects would stay offline.
it.each([
  ['no paired device', () => null, true],
  ['a phone paired directly', () => [{ ...phone(NOW), parentDeviceId: undefined }], true],
  ['a phone of another computer', () => [computer, phone(NOW)], false],
  ['such a phone unseen for 31 days', () => [computer, phone(NOW - 31 * DAY)], true],
  ['a damaged device list', () => 'damaged', false],
  ['one damaged row in the list', () => [computer, 'damaged'], false]
])('with %s', async (_name, devices, offline) => {
  const saved = devices()
  if (saved) {
    writeFileSync(join(userData, 'orca-devices.json'), JSON.stringify(saved))
  }
  await launch()
  expect(wslBridgeOffline()).toBe(offline)
  expect(wslBridgeOfflineState()).toBe(offline ? 'on' : 'phone_hold')
})

const noFileModes = platform.value === 'win32' || process.getuid?.() === 0

it.skipIf(noFileModes)('with a device list it may not read', async () => {
  writeFileSync(join(userData, 'orca-devices.json'), '[]', { mode: 0o000 })
  await launch()
  expect(wslBridgeOffline()).toBe(false)
})

// The pairing server then loads no device list, which holds the moves for up to a month.
it.skipIf(noFileModes).each([
  ['today', NOW, false],
  ['31 days ago', NOW - 31 * DAY, true]
])('with a pairing key unreadable since %s', async (_name, since, offline) => {
  writeFileSync(join(userData, 'orca-devices.json'), '[]')
  writeFileSync(join(userData, 'orca-e2ee-keypair.json'), '{}', { mode: 0o000 })
  writeFileSync(join(userData, 'wsl-move-phone-hold.json'), JSON.stringify({ unreadable: since }))
  await launch()
  expect(wslBridgeOffline()).toBe(offline)
})
