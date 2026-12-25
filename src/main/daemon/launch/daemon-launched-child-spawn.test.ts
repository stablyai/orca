import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  spawnProcess: vi.fn(() => ({}))
}))
vi.mock('@orca/process-host/fork-process', () => ({
  forkProcess: vi.fn(() => ({}))
}))

import { spawnProcess } from '@orca/process-host'
import { forkProcess } from '@orca/process-host/fork-process'
import {
  setInstalledBunAotRuntimePath,
  setStagedBunAotHelperResolver
} from '../../../shared/runtime/desktop-bun-aot-runtime'
import { setRunningAppImageGenerationRoot } from '../../cli/appimage/appimage-running-generation'
import { spawnDaemonChildProcess } from './daemon-launched-child-spawn'

const BUN_RUNTIME =
  process.platform === 'win32' ? 'C:/orca/runtime/orca-runtime.exe' : '/opt/orca/orca-runtime'
const savedExecPath = process.execPath

function setExecPath(value: string): void {
  Object.defineProperty(process, 'execPath', { configurable: true, value })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.stubEnv('ORCA_DISABLE_BUN_AOT_RUNTIME', '')
  vi.stubEnv('ORCA_TERMINAL_HOST_BIN', '')
  setInstalledBunAotRuntimePath(BUN_RUNTIME)
  setStagedBunAotHelperResolver(() => BUN_RUNTIME)
})

afterEach(() => {
  setExecPath(savedExecPath)
  setInstalledBunAotRuntimePath(null)
  setStagedBunAotHelperResolver(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function spawnedRuntime(entry: string, rustPtyHostBin?: string): string {
  vi.mocked(spawnProcess).mockClear()
  spawnDaemonChildProcess(
    {
      entryPath: `/entry/${entry}`,
      forkEntryPath: `/entry/${entry}`,
      userDataPath: '/data/user',
      socketPath: '/run/orca/daemon.sock',
      tokenPath: '/run/orca/daemon.token',
      pidPath: '/run/orca/daemon.pid',
      launchNonce: 'nonce-1',
      macosLoginSessionWatch: false,
      rustPtyHostBin
    },
    false
  )
  return vi.mocked(spawnProcess).mock.calls[0]?.[0].program ?? 'node'
}

describe('daemon runtime from an AppImage', () => {
  it('drops Bun only for a terminal daemon without a durable terminal host', () => {
    setExecPath('/tmp/.mount_orca-Test01/orca-ide')

    expect(spawnedRuntime('daemon-entry.js')).toBe('node')
    expect(spawnedRuntime('daemon-entry.js', '/gen/resources/bin/orca-terminal-host')).toBe(
      BUN_RUNTIME
    )
    // The provider relay opens no terminals, so a missing host must not change its runtime.
    expect(spawnedRuntime('daemon-relay-entry.js')).toBe(BUN_RUNTIME)

    setExecPath('/opt/Orca/orca-ide')
    expect(spawnedRuntime('daemon-entry.js')).toBe(BUN_RUNTIME)
  })

  it('binds only the terminal daemon to the running extracted copy', () => {
    setExecPath('/tmp/.mount_orca-Test01/orca-ide')
    setRunningAppImageGenerationRoot('/cache/ns/gen')

    spawnedRuntime('daemon-entry.js')
    const terminalEnv = vi.mocked(forkProcess).mock.calls[0]?.[0].env
    expect(terminalEnv?.ORCA_APPIMAGE_GENERATION_ROOT).toBe('/cache/ns/gen')

    spawnedRuntime('daemon-relay-entry.js')
    const relayEnv = vi.mocked(spawnProcess).mock.calls[0]?.[0].env
    expect(relayEnv).toBeDefined()
    expect(relayEnv).not.toHaveProperty('ORCA_APPIMAGE_GENERATION_ROOT')
  })
})
