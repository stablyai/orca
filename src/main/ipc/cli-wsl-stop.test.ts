import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'
import { noteWslDistroMayHaveStopped } from '../wsl/discovery/wsl-background-distro-gate'
import { onWslDistroLaunchSignal } from '../wsl/discovery/wsl-distro-launch-signal'
import { resolveRunningWslDistros } from '../wsl/discovery/wsl-running-distro-cache'
import type { IpcHandleListener } from './lazy-ipc-group'
import { registerCliHandlers } from './cli'

type Run = { code: number | null; stdout: string; stderr: string }
const state = vi.hoisted(
  (): {
    listed: string[]
    started: string[]
    answer: (script: string) => Run
    installedRecord: ReturnType<typeof vi.fn<() => Promise<void>>>
    removedRecord: ReturnType<typeof vi.fn<() => Promise<void>>>
    forgotRecord: ReturnType<typeof vi.fn<() => Promise<void>>>
  } => ({
    listed: [],
    started: [],
    answer: () => ({ code: 0, stdout: '', stderr: '' }),
    installedRecord: vi.fn<() => Promise<void>>(async () => {}),
    removedRecord: vi.fn<() => Promise<void>>(async () => {}),
    forgotRecord: vi.fn<() => Promise<void>>(async () => {})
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
        commandPath: 'C:\\Program Files\\Orca\\orca-ide.cmd',
        pathDirectory: 'C:\\Program Files\\Orca',
        pathConfigured: true,
        launcherPath: 'C:\\Program Files\\Orca\\orca-ide.cmd',
        installMethod: 'wrapper',
        supported: true,
        state: 'installed',
        currentTarget: null,
        unsupportedReason: null,
        detail: 'Installed'
      }
    }
  }
}))
vi.mock('../cli/wsl/wsl-cli-registration-registry', () => ({
  recordWslCliRegistrationInstalled: () => state.installedRecord(),
  recordWslCliRegistrationRemoved: () => state.removedRecord(),
  forgetWslCliRegistration: () => state.forgotRecord()
}))
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => '/tmp/orca-cli-test'
}))

const platform = process.platform
const isPathProbe = (script: string): boolean => script.includes('__ORCA_WSL_CAPTURE_BEGIN_')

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
  state.installedRecord.mockClear()
  state.removedRecord.mockClear()
  state.forgotRecord.mockClear()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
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
    expect(status).toMatchObject({
      supported: false,
      state: 'unsupported',
      unsupportedReason: 'wsl_unreachable',
      detail: expect.stringContaining('is not running')
    })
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
    const status = await settle(invoke(channel, { distro }))
    expect(status).toMatchObject({
      supported: false,
      state: 'unsupported',
      unsupportedReason: 'wsl_unreachable',
      detail: expect.stringContaining('is not running')
    })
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
  const removed = await settle(invoke('cli:removeWsl', { distro: 'DeletedDistro' }))
  expect(removed).toMatchObject({ state: 'not_installed' })
  expect(state.forgotRecord).toHaveBeenCalledTimes(1)
  expect(state.started).toHaveLength(1)
})

it('completes wake-enabled cli:getWslInstallStatus when login profile fails silently on a still-running distro', async () => {
  const invoke = createHandlers()
  const distro = 'CliSilentProfileRunning'
  state.listed = [distro]
  state.answer = (script) => {
    if (isPathProbe(script)) {
      return { code: 1, stdout: '', stderr: '' }
    }
    if (script.includes('printf %s "$HOME"')) {
      return { code: 0, stdout: '/home/qa', stderr: '' }
    }
    if (script.includes('wslpath')) {
      return { code: 0, stdout: 'yes', stderr: '' }
    }
    if (script.includes('__ORCA_MISSING__')) {
      return { code: 0, stdout: '__ORCA_MISSING__', stderr: '' }
    }
    return { code: 0, stdout: 'no', stderr: '' }
  }

  const status = await settle(invoke('cli:getWslInstallStatus', { distro, wakeWslDistro: true }))
  expect(status).toMatchObject({
    supported: true,
    state: 'not_installed',
    pathConfigured: null
  })
})
