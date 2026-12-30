import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as WslCliRegistry from '../cli/wsl/wsl-cli-registration-registry'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'
import {
  noteWslDistroMayHaveStopped,
  wasWslDistroWokenSince
} from '../wsl/discovery/wsl-background-distro-gate'
import { onWslDistroLaunchSignal } from '../wsl/discovery/wsl-distro-launch-signal'
import { resolveRunningWslDistros } from '../wsl/discovery/wsl-running-distro-cache'
import {
  holdWslDistroStopped,
  isWslDistroStoppedHeld,
  resetWslStoppedDistroHoldsForTests
} from '../wsl/filesystem/wsl-stopped-distro-hold'
import {
  buildWslBridgeScript,
  buildWslLauncher,
  getBridgePathFromCommandPath
} from '../cli/wsl/wsl-cli-scripts'
import type { IpcHandleListener } from './lazy-ipc-group'
import { registerCliHandlers } from './cli'

type Run = { code: number | null; stdout: string; stderr: string }
const HOST_LAUNCHER = 'C:\\Program Files\\Orca\\orca-ide.cmd'
const state = vi.hoisted(
  (): {
    listed: string[]
    started: string[]
    hostLauncherPath: string | null
    answer: (script: string) => Run
    installedRecord: ReturnType<typeof vi.fn<() => Promise<void>>>
    removedRecord: ReturnType<typeof vi.fn<() => Promise<void>>>
    forgotRecord: ReturnType<typeof vi.fn<(options?: { keepOwnership?: boolean }) => Promise<void>>>
    registry: typeof WslCliRegistry | null
  } => ({
    listed: [],
    started: [],
    hostLauncherPath: 'C:\\Program Files\\Orca\\orca-ide.cmd',
    answer: () => ({ code: 0, stdout: '', stderr: '' }),
    installedRecord: vi.fn<() => Promise<void>>(async () => {}),
    removedRecord: vi.fn<() => Promise<void>>(async () => {}),
    forgotRecord: vi.fn<(options?: { keepOwnership?: boolean }) => Promise<void>>(async () => {}),
    registry: null
  })
)

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() }
}))
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async (spec: { args?: readonly string[] }) => {
    const script = (spec.args ?? []).join(' ')
    state.started.push(script)
    // ast-grep-ignore: test-no-real-time-wait -- fake clock; run must advance past act start
    await new Promise((resolve) => setTimeout(resolve, 50))
    return { signal: null, timedOut: false, ...state.answer(script) }
  }
}))
vi.mock('../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  getDefaultWslDistro: () => 'Ubuntu',
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) => resolveRunningWslDistros(async () => [...state.listed], options)
}))
vi.mock('../wsl/execution/wsl-executable-path', () => ({
  resolveWslExecutablePathAsync: async () => 'wsl.exe'
}))
vi.mock('../wsl/execution/wsl-interop-spawn-directory', () => ({
  resolveWslInteropSpawnCwdAsync: async () => undefined
}))
vi.mock('../cli/cli-installer', () => ({
  CliInstaller: class {
    async getStatus() {
      return {
        platform: 'win32',
        commandName: 'orca-ide',
        commandPath: state.hostLauncherPath,
        pathDirectory: state.hostLauncherPath ? 'C:\\Program Files\\Orca' : null,
        pathConfigured: Boolean(state.hostLauncherPath),
        launcherPath: state.hostLauncherPath,
        installMethod: state.hostLauncherPath ? 'wrapper' : null,
        supported: Boolean(state.hostLauncherPath),
        state: state.hostLauncherPath ? 'installed' : 'unsupported',
        currentTarget: null,
        unsupportedReason: state.hostLauncherPath ? null : 'launcher_missing',
        detail: state.hostLauncherPath ? 'Installed' : 'The Windows Orca CLI launcher is missing.'
      }
    }
  }
}))
vi.mock('../cli/wsl/wsl-cli-registration-registry', async (importOriginal) => {
  const actual = await importOriginal<typeof WslCliRegistry>()
  state.registry = actual
  return {
    recordWslCliRegistrationInstalled: () => state.installedRecord(),
    recordWslCliRegistrationRemoved: () => state.removedRecord(),
    forgetWslCliRegistration: (
      _userDataPath: string,
      _distro: string,
      options?: { keepOwnership?: boolean }
    ) => state.forgotRecord(options)
  }
})
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => '/tmp/orca-cli-test'
}))

const platform = process.platform
const isPathProbe = (script: string): boolean => script.includes('__ORCA_WSL_CAPTURE_BEGIN_')
const BRIDGE_PATH = getBridgePathFromCommandPath('/home/qa/.local/bin/orca-ide')
const NOT_RUNNING = {
  supported: false,
  state: 'unsupported',
  unsupportedReason: 'wsl_unreachable',
  detail: expect.stringContaining('is not running')
}

function answerInstalledBridge(script: string): Run {
  const ok = (stdout: string): Run => ({ code: 0, stdout, stderr: '' })
  if (isPathProbe(script)) {
    const nonce = /__ORCA_WSL_CAPTURE_BEGIN_\s+([A-Za-z0-9_]+)__/.exec(script)?.[1]
    return ok(
      `__ORCA_WSL_CAPTURE_BEGIN_${nonce}__/home/qa/.local/bin:/usr/bin\0/home/qa\0/usr/bin/env__ORCA_WSL_CAPTURE_END_${nonce}__`
    )
  }
  return ok(
    script.includes('printf %s "$HOME"')
      ? '/home/qa'
      : script.includes('wslpath') || script.includes('case ":$PATH:"')
        ? 'yes'
        : script.includes(BRIDGE_PATH)
          ? buildWslBridgeScript()
          : script.includes('__ORCA_MISSING__')
            ? buildWslLauncher(HOST_LAUNCHER, BRIDGE_PATH)
            : ''
  )
}

function createHandlers() {
  const handlers = new Map<string, IpcHandleListener>()
  registerCliHandlers({
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  })
  return (channel: string, args?: unknown): Promise<unknown> =>
    Promise.resolve(Reflect.apply(handlers.get(channel)!, undefined, [null, args]))
}

async function settle<T>(work: Promise<T>): Promise<T> {
  const [result] = await Promise.all([work, vi.advanceTimersByTimeAsync(30_000)])
  return result
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
})
afterAll(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  state.started = []
  state.listed = []
  state.hostLauncherPath = HOST_LAUNCHER
  state.installedRecord.mockClear()
  state.removedRecord.mockClear()
  state.forgotRecord.mockClear()
  resetWslStoppedDistroHoldsForTests()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  resetWslStoppedDistroHoldsForTests()
})

it('aborts wake-enabled cli:getWslInstallStatus on mid-act terminate without spawning follow-up wsl.exe', async () => {
  const invoke = createHandlers()
  const distro = 'CliStatusStop'
  const launched: string[] = []
  const stopLaunch = onWslDistroLaunchSignal((d) => launched.push(d))
  state.listed = [distro]
  state.answer = () => {
    // Open WSL terminal dies from `wsl --terminate` while the first step runs.
    noteWslDistroMayHaveStopped(distro)
    setTimeout(() => (state.listed = []), 1_000)
    return { code: 0, stdout: '/home/qa', stderr: '' }
  }
  try {
    const status = await settle(invoke('cli:getWslInstallStatus', { distro, wakeWslDistro: true }))
    expect(status).toMatchObject(NOT_RUNNING)
    // Only the initial HOME read ran; interop, PATH probe, and launcher reads never spawned.
    expect(state.started).toHaveLength(1)
    expect(launched).toEqual([])
  } finally {
    stopLaunch()
  }
})

it('aborts cli:installWsl and cli:removeWsl on mid-act terminate without follow-up spawns or registration writes', async () => {
  const invoke = createHandlers()

  for (const [channel, distro] of [
    ['cli:installWsl', 'CliInstallStop'],
    ['cli:removeWsl', 'CliRemoveStop']
  ] as const) {
    state.started = []
    state.listed = [distro]
    state.answer = () => {
      noteWslDistroMayHaveStopped(distro)
      setTimeout(() => (state.listed = []), 1_000)
      return { code: 0, stdout: '/home/qa', stderr: '' }
    }
    expect(await settle(invoke(channel, { distro }))).toMatchObject(NOT_RUNNING)
    expect(state.started).toHaveLength(1)
  }
  expect(state.installedRecord).not.toHaveBeenCalled()
  expect(state.removedRecord).not.toHaveBeenCalled()

  // Unregister cleanup in cli:removeWsl still forgets deleted distros without a follow-up spawn.
  state.started = []
  state.listed = ['DeletedDistro']
  state.answer = () => ({
    code: 0xffffffff,
    stdout: 'There is no distribution with the supplied name.',
    stderr: ''
  })
  expect(await settle(invoke('cli:removeWsl', { distro: 'DeletedDistro' }))).toMatchObject({
    state: 'not_installed'
  })
  expect(state.forgotRecord).toHaveBeenCalledTimes(1)
  expect(state.forgotRecord).toHaveBeenLastCalledWith({ keepOwnership: false })
  expect(state.started).toHaveLength(1)
})

it('completes wake-enabled cli:getWslInstallStatus when login profile fails silently on a still-running distro', async () => {
  const invoke = createHandlers()
  const distro = 'CliSilentProfileRunning'
  state.listed = [distro]
  state.answer = (script) =>
    isPathProbe(script)
      ? { code: 1, stdout: '', stderr: '' }
      : script.includes('__ORCA_MISSING__')
        ? { code: 0, stdout: '__ORCA_MISSING__', stderr: '' }
        : answerInstalledBridge(script)

  expect(
    await settle(invoke('cli:getWslInstallStatus', { distro, wakeWslDistro: true }))
  ).toMatchObject({ supported: true, state: 'not_installed', pathConfigured: null })
})

it('returns stopped when a mid-act stop lands during the final bridge read, but keeps installed on false alarm', async () => {
  const invoke = createHandlers()

  // Real stop during the final bridge read: must return stopped, not installed.
  const stoppedDistro = 'CliFinalStepStop'
  state.listed = [stoppedDistro]
  state.answer = (script) => {
    if (script.includes(BRIDGE_PATH)) {
      noteWslDistroMayHaveStopped(stoppedDistro)
      setTimeout(() => (state.listed = []), 1_000)
    }
    return answerInstalledBridge(script)
  }
  expect(
    await settle(invoke('cli:getWslInstallStatus', { distro: stoppedDistro, wakeWslDistro: true }))
  ).toMatchObject(NOT_RUNNING)

  // False alarm on a still-running distro: still returns installed.
  const runningDistro = 'CliFinalStepFalseAlarm'
  state.listed = [runningDistro]
  state.answer = (script) => {
    if (script.includes(BRIDGE_PATH)) {
      noteWslDistroMayHaveStopped(runningDistro)
    }
    return answerInstalledBridge(script)
  }
  expect(
    await settle(invoke('cli:getWslInstallStatus', { distro: runningDistro, wakeWslDistro: true }))
  ).toMatchObject({ supported: true, state: 'installed' })
})

it('invalidates stale inspection state when install or remove write is interrupted before verification', async () => {
  const invoke = createHandlers()

  // Install write completes, then distro stops before post-install verification.
  const installDistro = 'CliInstallWriteInterrupted'
  state.listed = [installDistro]
  state.answer = (script) => {
    if (script.includes('cat <<') || script.includes('mkdir -p')) {
      noteWslDistroMayHaveStopped(installDistro)
      setTimeout(() => (state.listed = []), 1_000)
      return { code: 0, stdout: '', stderr: '' }
    }
    return script.includes('__ORCA_MISSING__')
      ? { code: 0, stdout: '__ORCA_MISSING__', stderr: '' }
      : answerInstalledBridge(script)
  }
  expect(await settle(invoke('cli:installWsl', { distro: installDistro }))).toMatchObject(
    NOT_RUNNING
  )
  expect(state.installedRecord).not.toHaveBeenCalled()
  expect(state.forgotRecord).toHaveBeenCalledTimes(1)
  expect(state.forgotRecord).toHaveBeenLastCalledWith({ keepOwnership: true })

  // Remove write completes, then distro stops before post-remove verification.
  state.forgotRecord.mockClear()
  const removeDistro = 'CliRemoveWriteInterrupted'
  state.listed = [removeDistro]
  state.answer = (script) => {
    if (script.includes('rm -f')) {
      noteWslDistroMayHaveStopped(removeDistro)
      setTimeout(() => (state.listed = []), 1_000)
      return { code: 0, stdout: '', stderr: '' }
    }
    return answerInstalledBridge(script)
  }
  expect(await settle(invoke('cli:removeWsl', { distro: removeDistro }))).toMatchObject(NOT_RUNNING)
  expect(state.removedRecord).not.toHaveBeenCalled()
  expect(state.forgotRecord).toHaveBeenCalledTimes(1)
  expect(state.forgotRecord).toHaveBeenLastCalledWith({ keepOwnership: true })

  // Real registry check: keepOwnership clears both negative-inspection TTL and reconciled freshness.
  const registry = state.registry!
  const dir = await mkdtemp(join(tmpdir(), 'orca-wsl-cli-reg-'))
  try {
    const timing = {
      now: 10_000,
      currentTarget: HOST_LAUNCHER,
      appVersion: '1.0.0',
      inspectableDistros: ['NegDistro']
    }
    await registry.recordWslCliRegistrationObservations(
      dir,
      [
        { distro: 'NegDistro', inspected: true, managed: false },
        {
          distro: 'RegDistro',
          inspected: true,
          managed: true,
          reconciled: { target: HOST_LAUNCHER, appVersion: '1.0.0' }
        }
      ],
      { now: 10_000 }
    )
    expect(
      await registry.getWslCliRegistrationCandidates(dir, ['NegDistro', 'RegDistro'], timing)
    ).toEqual([])
    await registry.forgetWslCliRegistration(dir, 'NegDistro', { keepOwnership: true })
    await registry.forgetWslCliRegistration(dir, 'RegDistro', { keepOwnership: true })
    expect(
      await registry.getWslCliRegistrationCandidates(dir, ['NegDistro', 'RegDistro'], timing)
    ).toEqual(['NegDistro', 'RegDistro'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('emits zero launch/wake signals when launcher is missing and avoids duplicate launch signals on healthy mutations', async () => {
  const invoke = createHandlers()
  const distro = 'CliNoLaunchOnMissingHost'
  const launched: string[] = []
  const stopLaunch = onWslDistroLaunchSignal((d) => launched.push(d))
  try {
    state.hostLauncherPath = null
    holdWslDistroStopped(distro)
    const startedAt = performance.now()
    expect(await settle(invoke('cli:removeWsl', { distro }))).toMatchObject({
      supported: false,
      unsupportedReason: 'launcher_missing'
    })
    await expect(settle(invoke('cli:installWsl', { distro }))).rejects.toThrow(
      'launcher is missing'
    )
    expect(state.started).toEqual([])
    expect(launched).toEqual([])
    expect(wasWslDistroWokenSince(distro, startedAt)).toBe(false)
    expect(isWslDistroStoppedHeld(distro)).toBe(true)

    // Healthy install must not emit an extra duplicate launch signal beyond per-command runner signals.
    state.hostLauncherPath = HOST_LAUNCHER
    const healthyDistro = 'CliHealthyNoDupLaunch'
    state.listed = [healthyDistro]
    state.started = []
    launched.length = 0
    let written = false
    state.answer = (script) => {
      if (script.includes('cat <<') || script.includes('mkdir -p')) {
        written = true
        return { code: 0, stdout: '', stderr: '' }
      }
      if (!written && script.includes('__ORCA_MISSING__')) {
        return { code: 0, stdout: '__ORCA_MISSING__', stderr: '' }
      }
      return answerInstalledBridge(script)
    }
    expect(await settle(invoke('cli:installWsl', { distro: healthyDistro }))).toMatchObject({
      supported: true,
      state: 'installed'
    })
    const commandRuns = state.started.filter((script) => !isPathProbe(script)).length
    expect(launched).toHaveLength(commandRuns)
  } finally {
    stopLaunch()
  }
})
