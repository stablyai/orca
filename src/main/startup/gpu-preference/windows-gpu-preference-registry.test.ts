import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// An in-memory UserGpuPreferences key that reg.exe reads and writes.
const { registry, runReg } = vi.hoisted(() => {
  const GPU_KEY = 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences'
  const registry = { values: new Map<string, string>(), readable: true }
  const result = (code: number, stdout = '') => ({ code, stdout, stderr: '' })
  const runReg = async ({ args }: { args: string[] }) => {
    const [verb, key] = args
    const name = args[args.indexOf('/v') + 1]
    // A write to another key fails; without /f reg.exe would wait for an answer.
    if (verb !== 'query' && (key !== GPU_KEY || !args.includes('/f'))) {
      return result(1)
    }
    if (verb === 'add') {
      registry.values.set(name, args[args.indexOf('/d') + 1])
      return result(0)
    }
    if (verb === 'delete') {
      return result(registry.values.delete(name) ? 0 : 1)
    }
    if (!registry.readable) {
      return result(1)
    }
    if (!args.includes('/v')) {
      return result(0)
    }
    const value = registry.values.get(name)
    return value === undefined
      ? result(1)
      : result(0, `\r\n${key}\r\n    ${name}    REG_SZ    ${value}\r\n\r\n`)
  }
  return { registry, runReg }
})

const launch = vi.hoisted(() => ({ gpuFallbackActiveThisLaunch: false }))

vi.mock('electron', () => ({ app: { isPackaged: true } }))
vi.mock('../main-process-state', () => ({ mainProcessState: launch }))
vi.mock('@orca/process-host', () => ({ runProcess: runReg }))
// Another program's malformed value makes the addon refuse the whole shared key.
vi.mock('../../windows/windows-native-registry', () => ({
  WINDOWS_REG_SZ: 1,
  loadWindowsNativeRegistry: () => ({
    HK: { CU: 1, LM: 2 },
    getRegistryKey: () => {
      throw new Error('Registry string value has a malformed odd byte length')
    }
  })
}))

import { ensureProfileStateAuthorityMarker } from '../../persistence/profile-state/database/profile-state-authority-marker'
import { writeGpuPreferenceMarker } from './gpu-preference-marker'
import {
  queueGpuPreferenceRegistrySync,
  queueRelaunchProfileGpuPreference
} from './profile-gpu-preference-sync'
import { syncWindowsGpuPreferenceRegistry } from './windows-gpu-preference-registry'
import { drainGpuPreferenceRegistrySync } from './windows-gpu-preference-sync-queue'

const EXE = 'C:\\Apps\\Orca.exe'
const OTHER_EXE = 'C:\\Apps\\Other.exe'
const realPlatform = process.platform
let userDataPath: string

function sync(
  preference: 'auto' | 'high-performance',
  trigger: 'startup' | 'change' = 'change'
): Promise<void> {
  return syncWindowsGpuPreferenceRegistry({ preference, trigger, exePath: EXE, userDataPath })
}

describe('syncWindowsGpuPreferenceRegistry when the shared key cannot be read whole', () => {
  beforeEach(async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    userDataPath = await mkdtemp(join(tmpdir(), 'orca-gpu-registry-'))
    registry.values = new Map([[OTHER_EXE, 'GpuPreference=1;']])
    registry.readable = true
    launch.gpuFallbackActiveThisLaunch = false
  })

  afterEach(async () => {
    Object.defineProperty(process, 'platform', { value: realPlatform })
    await rm(userDataPath, { recursive: true, force: true })
  })

  it("keeps the entry's other flags and restores the original on auto", async () => {
    registry.values.set(EXE, 'AutoHDREnable=2097;')

    await sync('high-performance')
    expect(registry.values.get(EXE)).toBe('AutoHDREnable=2097;GpuPreference=2;')

    await sync('auto')
    expect(registry.values.get(EXE)).toBe('AutoHDREnable=2097;')
    expect(registry.values.get(OTHER_EXE)).toBe('GpuPreference=1;')
  })

  it('adds an entry when there was none and removes it on auto', async () => {
    await sync('high-performance')
    expect(registry.values.get(EXE)).toBe('GpuPreference=2;')

    await sync('auto')
    expect([...registry.values]).toEqual([[OTHER_EXE, 'GpuPreference=1;']])
  })

  it('does not take back a choice the user made in Windows, across restarts', async () => {
    await sync('high-performance')
    registry.values.set(EXE, 'GpuPreference=1;')

    await sync('high-performance', 'startup')
    await sync('high-performance', 'startup')
    expect(registry.values.get(EXE)).toBe('GpuPreference=1;')

    await sync('high-performance')
    expect(registry.values.get(EXE)).toBe('GpuPreference=2;')
  })

  it("has the opened profile's choice in place before a profile switch relaunches", async () => {
    writeGpuPreferenceMarker(userDataPath, 'low-power', 'source')
    writeGpuPreferenceMarker(userDataPath, 'high-performance', 'destination')
    registry.values.set(process.execPath, 'AutoHDREnable=2097;')
    const switchTo = async (profileId: string): Promise<string | undefined> => {
      queueRelaunchProfileGpuPreference(profileId, userDataPath)
      await drainGpuPreferenceRegistrySync()
      return registry.values.get(process.execPath)
    }

    expect(await switchTo('never-started')).toBe('AutoHDREnable=2097;')
    launch.gpuFallbackActiveThisLaunch = true
    expect(await switchTo('destination')).toBe('AutoHDREnable=2097;')
    launch.gpuFallbackActiveThisLaunch = false
    expect(await switchTo('destination')).toBe('AutoHDREnable=2097;GpuPreference=2;')

    // The profile being left can still save a setting while it closes.
    queueGpuPreferenceRegistrySync('low-power', 'change', userDataPath)
    await drainGpuPreferenceRegistrySync()
    expect(registry.values.get(process.execPath)).toBe('AutoHDREnable=2097;GpuPreference=2;')
    // The switch failed, so the profile being left opens again.
    expect(await switchTo('source')).toBe('AutoHDREnable=2097;GpuPreference=1;')
    // A profile without a choice starts on Automatic, not on the last profile's GPU.
    expect(await switchTo('never-started')).toBe('AutoHDREnable=2097;')
  })

  it('ignores a choice kept by a profile whose database is gone, as its launch does', async () => {
    writeGpuPreferenceMarker(userDataPath, 'high-performance', 'lost')
    const profileDir = join(userDataPath, 'profiles', 'lost')
    await mkdir(profileDir, { recursive: true })
    queueRelaunchProfileGpuPreference('lost', userDataPath)
    await drainGpuPreferenceRegistrySync()
    expect(registry.values.get(process.execPath)).toBe('GpuPreference=2;')

    ensureProfileStateAuthorityMarker(join(profileDir, 'profile-state.db'))
    queueRelaunchProfileGpuPreference('lost', userDataPath)
    await drainGpuPreferenceRegistrySync()
    expect(registry.values.has(process.execPath)).toBe(false)
  })

  it('leaves the entry alone when reg.exe cannot read the key either', async () => {
    registry.values.set(EXE, 'AutoHDREnable=2097;')
    registry.readable = false

    await sync('high-performance')
    expect(registry.values.get(EXE)).toBe('AutoHDREnable=2097;')
  })
})
