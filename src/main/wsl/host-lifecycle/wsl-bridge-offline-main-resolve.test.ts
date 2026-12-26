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

// Such a phone holds Orca's own moves, so offline projects would stay offline.
it.each([
  ['no paired device', () => null, true],
  ['a phone paired directly', () => [{ ...phone(NOW), parentDeviceId: undefined }], true],
  ['a phone of another computer', () => [computer, phone(NOW)], false],
  ['such a phone unseen for 31 days', () => [computer, phone(NOW - 31 * DAY)], true],
  ['a damaged device list', () => 'damaged', false]
])('with %s', async (_name, devices, offline) => {
  const saved = devices()
  if (saved) {
    writeFileSync(join(userData, 'orca-devices.json'), JSON.stringify(saved))
  }
  noteWslMoveAutoMoveAtLaunch(100, true)
  noteWslBridgeOfflineAtLaunch({ percent: 100 })
  await resolveMainWslBridgeOffline(
    { getSettings: () => ({ experimentalWslHosts: true }) },
    {
      serveMode: false,
      phoneHoldsMoves: () => phoneHoldsWslMoves(userData)
    }
  )
  expect(wslBridgeOffline()).toBe(offline)
  expect(wslBridgeOfflineState()).toBe(offline ? 'on' : 'phone_hold')
})
