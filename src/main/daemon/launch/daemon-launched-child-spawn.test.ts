import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  spawnProcess: vi.fn(() => ({}))
}))
vi.mock('@orca/process-host/fork-process', () => ({
  forkProcess: vi.fn(() => ({}))
}))

import { resolveAppImageExtractedRoot } from '../../cli/appimage/appimage-extracted-root'
import {
  appImageHostBindingEnv,
  ORCA_APPIMAGE_APP_VERSION_ENV,
  ORCA_APPIMAGE_GENERATION_ROOT_ENV,
  ORCA_APPIMAGE_SOURCE_PATH_ENV
} from '../../pty/rust-pty-host/rust-pty-binary-path'
import {
  setInstalledBunAotRuntimePath,
  setStagedBunAotHelperResolver
} from '../../../shared/runtime/desktop-bun-aot-runtime'
import {
  spawnDaemonChildProcess,
  usesBunAotForDaemonChild,
  type DaemonChildSpawnOptions
} from './daemon-launched-child-spawn'

const HOST_AOT_PATH =
  process.platform === 'win32' ? 'C:/orca/runtime/orca-runtime.exe' : '/opt/orca/orca-runtime'

const ENV_KEYS = [
  'XDG_CACHE_HOME',
  'APPIMAGE',
  'APPDIR',
  'ORCA_APPIMAGE_SOURCE_PATH',
  'ORCA_APPIMAGE_GENERATION_ROOT',
  'ORCA_APPIMAGE_APP_VERSION',
  'ORCA_TERMINAL_HOST_BIN',
  'ORCA_APP_RESOURCES_PATH',
  'ORCA_DISABLE_BUN_AOT_RUNTIME',
  'ORCA_DESKTOP_BUN_AOT_RUNTIME'
] as const
const savedEnv = new Map<string, string | undefined>()
const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const savedExecPath = Object.getOwnPropertyDescriptor(process, 'execPath')
const tempRoots: string[] = []

for (const key of ENV_KEYS) {
  savedEnv.set(key, process.env[key])
}

beforeEach(() => {
  vi.clearAllMocks()
  setInstalledBunAotRuntimePath(null)
  setStagedBunAotHelperResolver(() => HOST_AOT_PATH)
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key)
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  if (savedPlatform) {
    Object.defineProperty(process, 'platform', savedPlatform)
  }
  if (savedExecPath) {
    Object.defineProperty(process, 'execPath', savedExecPath)
  }
  setInstalledBunAotRuntimePath(null)
  setStagedBunAotHelperResolver(null)
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function stubPlatform(platform: NodeJS.Platform, execPath?: string): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  if (execPath) {
    Object.defineProperty(process, 'execPath', { configurable: true, value: execPath })
  }
}

function baseOptions(): DaemonChildSpawnOptions {
  return {
    entryPath: '/entry/daemon-entry.js',
    forkEntryPath: '/entry/daemon-entry.js',
    userDataPath: '/data/user',
    socketPath: '/run/orca/daemon.sock',
    tokenPath: '/run/orca/daemon.token',
    pidPath: '/run/orca/daemon.pid',
    launchNonce: 'nonce-1',
    macosLoginSessionWatch: false
  }
}

describe('spawnDaemonChildProcess AppImage generation binding', () => {
  it('binds the source, resolved generation and version for an AppImage daemon launch', async () => {
    stubPlatform('linux')
    const root = mkdtempSync(join(tmpdir(), 'orca-daemon-appimage-')).replaceAll('\\', '/')
    tempRoots.push(root)
    const appImagePath = `${root}/orca-linux.AppImage`
    writeFileSync(appImagePath, 'appimage payload')
    process.env.XDG_CACHE_HOME = `${root}/xdg-cache`
    delete process.env.APPIMAGE
    delete process.env.APPDIR
    delete process.env.ORCA_APPIMAGE_SOURCE_PATH
    delete process.env.ORCA_APPIMAGE_GENERATION_ROOT
    delete process.env.ORCA_APPIMAGE_APP_VERSION
    delete process.env.ORCA_TERMINAL_HOST_BIN

    const extracted = resolveAppImageExtractedRoot({ appImagePath })
    expect(extracted).not.toBeNull()

    const options: DaemonChildSpawnOptions = {
      ...baseOptions(),
      entryPath: '/tmp/.mount_orca-Test01/resources/app.asar/out/main/daemon-entry.js',
      forkEntryPath: '/tmp/.mount_orca-Test01/resources/app.asar/out/main/daemon-entry.js',
      appImage: {
        appImagePath,
        entryPathInAppDir: 'resources/app.asar/out/main/daemon-entry.js',
        appPathInAppDir: 'resources/app.asar',
        appVersion: '1.4.316'
      },
      appImageBindingEnv: await appImageHostBindingEnv({
        appImagePath,
        appVersion: '1.4.316'
      }),
      userDataPath: '/home/user/.config/orca'
    }
    spawnDaemonChildProcess(options, false)
    const { spawnProcess } = await import('@orca/process-host')
    const calls = vi.mocked(spawnProcess).mock.calls
    expect(calls).toHaveLength(1)
    const env = calls[0]?.[0].env
    expect(resolve(env?.[ORCA_APPIMAGE_SOURCE_PATH_ENV] ?? '')).toBe(resolve(appImagePath))
    expect(resolve(env?.[ORCA_APPIMAGE_GENERATION_ROOT_ENV] ?? '')).toBe(
      resolve(extracted?.rootPath ?? '')
    )
    expect(env?.[ORCA_APPIMAGE_APP_VERSION_ENV]).toBe('1.4.316')
  })
})

describe('spawnDaemonChildProcess Bun AOT selection', () => {
  it('runs an AppImage fallback without a durable host on the standard runtime, not Bun AOT', async () => {
    stubPlatform('linux', '/tmp/appimage_extracted_abc123/orca-ide')
    setInstalledBunAotRuntimePath(HOST_AOT_PATH)
    spawnDaemonChildProcess(baseOptions(), false)

    const { forkProcess } = await import('@orca/process-host/fork-process')
    const { spawnProcess } = await import('@orca/process-host')
    const forked = vi.mocked(forkProcess).mock.calls
    expect(forked).toHaveLength(1)
    expect(forked[0]?.[0].env?.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(vi.mocked(spawnProcess)).not.toHaveBeenCalled()
    expect(usesBunAotForDaemonChild(baseOptions())).toBe(false)
  })

  it('keeps the Bun AOT runtime with a durable host or outside an AppImage launch', async () => {
    setInstalledBunAotRuntimePath(HOST_AOT_PATH)
    stubPlatform('linux', '/tmp/appimage_extracted_abc123/orca-ide')
    spawnDaemonChildProcess(
      { ...baseOptions(), rustPtyHostBin: '/durable/bin/orca-terminal-host' },
      false
    )

    const { spawnProcess } = await import('@orca/process-host')
    const spawned = vi.mocked(spawnProcess).mock.calls
    expect(spawned).toHaveLength(1)
    expect(spawned[0]?.[0].program).toBe(HOST_AOT_PATH)
    expect(spawned[0]?.[0].args).toContain('--orca-internal-child')
    expect(
      usesBunAotForDaemonChild({
        ...baseOptions(),
        rustPtyHostBin: '/durable/bin/orca-terminal-host'
      })
    ).toBe(true)

    vi.mocked(spawnProcess).mockClear()
    stubPlatform('linux', '/usr/bin/orca-ide')
    spawnDaemonChildProcess(baseOptions(), false)
    expect(vi.mocked(spawnProcess).mock.calls[0]?.[0].program).toBe(HOST_AOT_PATH)
    expect(usesBunAotForDaemonChild(baseOptions())).toBe(true)
  })
})
