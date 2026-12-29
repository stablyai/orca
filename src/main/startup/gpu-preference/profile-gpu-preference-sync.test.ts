import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { syncRegistry, state } = vi.hoisted(() => ({
  syncRegistry: vi.fn(async (_options: unknown) => {}),
  state: { gpuFallbackActiveThisLaunch: false }
}))

vi.mock('electron', () => ({ app: { isPackaged: true } }))
vi.mock('../main-process-state', () => ({ mainProcessState: state }))
vi.mock('./windows-gpu-preference-registry', () => ({
  syncWindowsGpuPreferenceRegistry: syncRegistry
}))

import { writeGpuPreferenceMarker } from './gpu-preference-marker'
import { queueDestinationProfileGpuPreference } from './profile-gpu-preference-sync'
import { drainGpuPreferenceRegistrySync } from './windows-gpu-preference-sync-queue'

const realPlatform = process.platform
let userDataPath: string

beforeEach(async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  userDataPath = await mkdtemp(join(tmpdir(), 'orca-gpu-profile-'))
  writeGpuPreferenceMarker(userDataPath, 'low-power', 'source')
  writeGpuPreferenceMarker(userDataPath, 'high-performance', 'destination')
  state.gpuFallbackActiveThisLaunch = false
  syncRegistry.mockClear()
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  await rm(userDataPath, { recursive: true, force: true })
})

it("writes the destination profile's choice, as its startup would, before the relaunch drain ends", async () => {
  queueDestinationProfileGpuPreference('destination', userDataPath)
  await drainGpuPreferenceRegistrySync()
  expect(syncRegistry.mock.calls).toEqual([
    [
      {
        preference: 'high-performance',
        trigger: 'startup',
        exePath: process.execPath,
        userDataPath
      }
    ]
  ])
})

it('leaves the registry alone for a profile with no recorded choice and in a safe-graphics launch', async () => {
  queueDestinationProfileGpuPreference('never-started', userDataPath)
  state.gpuFallbackActiveThisLaunch = true
  queueDestinationProfileGpuPreference('destination', userDataPath)
  await drainGpuPreferenceRegistrySync()
  expect(syncRegistry).not.toHaveBeenCalled()
})
