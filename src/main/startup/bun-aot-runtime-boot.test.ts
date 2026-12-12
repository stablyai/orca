import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  userData: '',
  willQuit: [] as (() => void)[]
}))
const lifecycle = vi.hoisted(() => ({
  onBootInitialized: vi.fn(),
  prestageForUpdate: vi.fn(),
  dispose: vi.fn(),
  setPrestage: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => electron.userData,
    getVersion: () => '1.4.999',
    once: (_event: string, cb: () => void) => electron.willQuit.push(cb)
  }
}))
vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../runtime/bun-aot-runtime-lifecycle', () => ({
  createBunAotRuntimeLifecycleController: () => lifecycle,
  setBunAotRuntimePrestageHandler: lifecycle.setPrestage
}))

import {
  getInstalledBunAotRuntimePath,
  setInstalledBunAotRuntimePath
} from '../../shared/runtime/desktop-bun-aot-runtime'
import type { Store } from '../persistence/loading-store/store'
import { resetBunAotRuntimeBootForTests, startBunAotRuntime } from './bun-aot-runtime-boot'
import { bunAotRuntimeInstallPath } from '../runtime/bun-aot-runtime-download'

const storeWith = (experimentalBunAotRuntime: boolean): Store =>
  ({ getSettings: () => ({ experimentalBunAotRuntime }) }) as unknown as Store

async function installBinary(): Promise<string> {
  const path = bunAotRuntimeInstallPath(electron.userData, '1.4.999')
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, '')
  return path
}

describe('startBunAotRuntime (headless serve boot)', () => {
  beforeEach(async () => {
    electron.userData = await mkdtemp(join(tmpdir(), 'bun-aot-boot-'))
    electron.willQuit.length = 0
    vi.clearAllMocks()
    resetBunAotRuntimeBootForTests()
    setInstalledBunAotRuntimePath(null)
    vi.stubEnv('ORCA_DISABLE_BUN_AOT_RUNTIME', '')
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    setInstalledBunAotRuntimePath(null)
    await rm(electron.userData, { recursive: true, force: true })
  })

  it('activates an installed binary when the persisted setting is on', async () => {
    const path = await installBinary()
    await startBunAotRuntime(storeWith(true)).ready
    expect(getInstalledBunAotRuntimePath()).toBe(path)
    expect(lifecycle.onBootInitialized).toHaveBeenCalledWith(true)
  })

  it('reports a missing binary so the lifecycle can self-heal', async () => {
    await startBunAotRuntime(storeWith(true)).ready
    expect(getInstalledBunAotRuntimePath()).toBeNull()
    expect(lifecycle.onBootInitialized).toHaveBeenCalledWith(false)
  })

  it('stays on Node when the setting is off', async () => {
    await installBinary()
    await startBunAotRuntime(storeWith(false)).ready
    expect(getInstalledBunAotRuntimePath()).toBeNull()
  })

  it('honours the kill switch even with the setting on', async () => {
    await installBinary()
    vi.stubEnv('ORCA_DISABLE_BUN_AOT_RUNTIME', '1')
    await startBunAotRuntime(storeWith(true)).ready
    expect(getInstalledBunAotRuntimePath()).toBeNull()
  })

  it('wires update pre-staging and disposes on quit', async () => {
    await startBunAotRuntime(storeWith(true)).ready
    expect(lifecycle.setPrestage).toHaveBeenCalledWith(expect.any(Function))
    electron.willQuit.forEach((cb) => cb())
    expect(lifecycle.setPrestage).toHaveBeenLastCalledWith(null)
    expect(lifecycle.dispose).toHaveBeenCalled()
  })

  it('is idempotent: a second call reuses the first boot', async () => {
    const first = startBunAotRuntime(storeWith(true))
    const second = startBunAotRuntime(storeWith(true))
    await second.ready
    expect(second).toBe(first)
    expect(lifecycle.onBootInitialized).toHaveBeenCalledTimes(1)
    expect(lifecycle.setPrestage).toHaveBeenCalledTimes(1)
    expect(electron.willQuit).toHaveLength(1)
  })
})
