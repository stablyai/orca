import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  spawnDaemonChildProcess: vi.fn(),
  isDurableDaemonScopeSupported: vi.fn(async () => false)
}))

vi.mock('./daemon-launched-child-spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof LaunchedChildSpawnModule>()),
  spawnDaemonChildProcess: mocks.spawnDaemonChildProcess
}))
vi.mock('../process-scopes/daemon-cgroup-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof DaemonCgroupScopeModule>()),
  isDurableDaemonScopeSupported: mocks.isDurableDaemonScopeSupported
}))

import {
  setInstalledBunAotRuntimePath,
  setStagedBunAotHelperResolver
} from '../../../shared/runtime/desktop-bun-aot-runtime'
import type * as LaunchedChildSpawnModule from './daemon-launched-child-spawn'
import type * as DaemonCgroupScopeModule from '../process-scopes/daemon-cgroup-scope'
import { launchDaemonChild } from './daemon-launched-child'
import {
  usesBunAotForDaemonChild,
  type DaemonChildSpawnOptions
} from './daemon-launched-child-spawn'

const HOST_AOT_PATH =
  process.platform === 'win32' ? 'C:/orca/runtime/orca-runtime.exe' : '/opt/orca/orca-runtime'
const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const savedExecPath = Object.getOwnPropertyDescriptor(process, 'execPath')

class FakeStderr extends EventEmitter {
  destroy = vi.fn()
}

class FakeChild extends EventEmitter {
  pid = 4242
  stderr = new FakeStderr()
  disconnect = vi.fn()
  unref = vi.fn()
}

function stubProcess(overrides: { platform?: NodeJS.Platform; execPath?: string }): void {
  if (overrides.platform) {
    Object.defineProperty(process, 'platform', { configurable: true, value: overrides.platform })
  }
  if (overrides.execPath) {
    Object.defineProperty(process, 'execPath', { configurable: true, value: overrides.execPath })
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

function installFakeReadyChild(): FakeChild {
  const child = new FakeChild()
  mocks.spawnDaemonChildProcess.mockImplementationOnce(() => {
    queueMicrotask(() => {
      child.emit('message', { type: 'ready', pid: 4242, startedAtMs: 1_700_000_000_000 })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeChild implements the ChildProcess surface launchDaemonChild uses.
    return child as unknown as ChildProcess
  })
  return child
}

function capturedOptions(): DaemonChildSpawnOptions | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launchDaemonChild passes DaemonChildSpawnOptions to the mocked spawn.
  return mocks.spawnDaemonChildProcess.mock.calls[0]?.[0] as DaemonChildSpawnOptions | undefined
}

beforeEach(() => {
  vi.clearAllMocks()
  setInstalledBunAotRuntimePath(null)
  setStagedBunAotHelperResolver(() => HOST_AOT_PATH)
})

afterEach(() => {
  if (savedPlatform) {
    Object.defineProperty(process, 'platform', savedPlatform)
  }
  if (savedExecPath) {
    Object.defineProperty(process, 'execPath', savedExecPath)
  }
  setInstalledBunAotRuntimePath(null)
  setStagedBunAotHelperResolver(null)
})

describe('launchDaemonChild AppImage direct fallback', () => {
  it('selects the standard runtime when the AppImage fallback has no durable terminal host', async () => {
    stubProcess({ platform: 'linux', execPath: '/tmp/appimage_extracted_abc123/orca-ide' })
    setInstalledBunAotRuntimePath(HOST_AOT_PATH)
    const child = installFakeReadyChild()

    const launched = await launchDaemonChild(baseOptions())

    expect(launched.identity.pid).toBe(4242)
    expect(child.disconnect).toHaveBeenCalled()
    const captured = capturedOptions()
    expect(captured && usesBunAotForDaemonChild(captured)).toBe(false)
  })

  it('keeps the Bun AOT runtime when the AppImage fallback has a durable terminal host', async () => {
    stubProcess({ platform: 'linux', execPath: '/tmp/appimage_extracted_abc123/orca-ide' })
    setInstalledBunAotRuntimePath(HOST_AOT_PATH)
    installFakeReadyChild()

    await launchDaemonChild({
      ...baseOptions(),
      rustPtyHostBin: '/durable/bin/orca-terminal-host'
    })

    const captured = capturedOptions()
    expect(captured?.disableDesktopBunAot).not.toBe(true)
    expect(captured && usesBunAotForDaemonChild(captured)).toBe(true)
  })

  it('keeps the Bun AOT runtime for a direct fallback outside an AppImage launch', async () => {
    stubProcess({ platform: 'linux', execPath: '/usr/bin/orca-ide' })
    setInstalledBunAotRuntimePath(HOST_AOT_PATH)
    installFakeReadyChild()

    await launchDaemonChild(baseOptions())

    const captured = capturedOptions()
    expect(captured?.disableDesktopBunAot).not.toBe(true)
    expect(captured && usesBunAotForDaemonChild(captured)).toBe(true)
  })
})
