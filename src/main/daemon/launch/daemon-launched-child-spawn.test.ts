import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  setInstalledBunAotRuntimePath,
  setStagedBunAotHelperResolver
} from '../../../shared/runtime/desktop-bun-aot-runtime'
import * as launchedChild from './daemon-launched-child'
import { spawnDaemonChildProcess } from './daemon-launched-child-spawn'
import { createOutOfProcessLauncher } from './daemon-out-of-process-launcher'

const BUN_RUNTIME =
  process.platform === 'win32' ? 'C:/orca/runtime/orca-runtime.exe' : '/opt/orca/orca-runtime'
const savedExecPath = process.execPath
const savedResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')

let base: string

function setExecPath(value: string): void {
  Object.defineProperty(process, 'execPath', { configurable: true, value })
}

function writeExecutable(path: string, content: string | Buffer = ''): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, { mode: 0o755 })
}

/** Makes this process look like the window of a mounted AppImage; returns its resources folder. */
function mountAppImage(): string {
  const appDir = join(base, '.mount_orca-Test01')
  const resources = join(appDir, 'resources')
  const header = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0, 0x41, 0x49, 0x02])
  writeExecutable(join(base, 'orca.AppImage'), header)
  writeExecutable(join(appDir, 'orca-ide'))
  writeExecutable(join(appDir, 'AppRun'))
  writeExecutable(join(resources, 'package-type'), 'AppImage')
  writeExecutable(join(resources, 'app.asar.unpacked/out/main/daemon-entry.js'))
  writeExecutable(join(resources, 'bin/orca-terminal-host'))
  setExecPath(join(appDir, 'orca-ide'))
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: resources })
  vi.stubEnv('APPIMAGE', join(base, 'orca.AppImage'))
  vi.stubEnv('APPDIR', appDir)
  vi.stubEnv('XDG_CACHE_HOME', join(base, 'cache'))
  installFakeAppEnvironment({
    getPath: () => base,
    getAppPath: () => join(resources, 'app.asar'),
    getVersion: () => '1.4.316',
    isPackaged: () => true
  })
  return resources
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'orca-daemon-spawn-'))
  vi.clearAllMocks()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.stubEnv('ORCA_DISABLE_BUN_AOT_RUNTIME', '')
  vi.stubEnv('ORCA_TERMINAL_HOST_BIN', '')
  setInstalledBunAotRuntimePath(BUN_RUNTIME)
  setStagedBunAotHelperResolver(() => BUN_RUNTIME)
})

afterEach(() => {
  setExecPath(savedExecPath)
  if (savedResourcesPath) {
    Object.defineProperty(process, 'resourcesPath', savedResourcesPath)
  } else {
    Reflect.deleteProperty(process, 'resourcesPath')
  }
  rmSync(base, { recursive: true, force: true })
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

  it.skipIf(process.platform === 'win32')(
    'binds a daemon launched before serve unpacks the copy, so it uses that copy later',
    async () => {
      const resources = mountAppImage()
      vi.spyOn(launchedChild, 'launchDaemonChild').mockImplementation(async (options) => {
        spawnDaemonChildProcess({ ...options, fdClosingExec: undefined }, false)
        throw new Error('spawned')
      })
      const launch = createOutOfProcessLauncher(base)
      await expect(
        launch({ socketPath: join(base, 'd.sock'), tokenPath: join(base, 'd.token') })
      ).rejects.toThrow('spawned')

      const daemonEnv = vi.mocked(forkProcess).mock.calls[0]?.[0].env
      const copy = daemonEnv?.ORCA_APPIMAGE_GENERATION_ROOT ?? ''
      expect(copy.startsWith(join(base, 'cache/orca/appimage/'))).toBe(true)
      expect(daemonEnv?.ORCA_APPIMAGE_APP_VERSION).toBe('1.4.316')

      spawnedRuntime('daemon-relay-entry.js')
      const relayEnv = vi.mocked(spawnProcess).mock.calls[0]?.[0].env
      expect(relayEnv).toBeDefined()
      expect(relayEnv).not.toHaveProperty('ORCA_APPIMAGE_GENERATION_ROOT')

      // The daemon knows the copy only through its environment.
      vi.resetModules()
      vi.stubEnv('ORCA_APPIMAGE_GENERATION_ROOT', copy)
      vi.stubEnv('ORCA_APPIMAGE_APP_VERSION', '1.4.316')
      const daemon = await import('../../pty/rust-pty-host/rust-pty-binary-path')
      const candidates = () =>
        daemon.resolveRustPtyHostBinaryCandidates({
          isPackaged: true,
          resourcesPath: resources,
          moduleDir: join(resources, 'app.asar/out/main')
        })
      expect(await candidates()).toEqual([])
      writeExecutable(join(copy, 'resources/bin/orca-terminal-host'))
      writeExecutable(
        join(copy, 'resources/app.asar.unpacked/out/package.json'),
        '{"version":"1.4.316"}'
      )
      expect(await candidates()).toEqual([join(copy, 'resources/bin/orca-terminal-host')])
    }
  )
})
