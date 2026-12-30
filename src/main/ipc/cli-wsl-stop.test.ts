import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as WslCliRegistry from '../cli/wsl/wsl-cli-registration-registry'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'
import { reconcileManagedWslCliRegistrations } from '../cli/wsl/wsl-cli-registration-reconciliation'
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
type ForgetOpts = { keepOwnership?: boolean; pendingVerification?: boolean }
const LAUNCHER = 'C:\\Program Files\\Orca\\orca-ide.cmd'
const ok = (stdout = ''): Run => ({ code: 0, stdout, stderr: '' })
const state: {
  listed: string[]
  lists: number
  started: string[]
  launcher: string | null
  answer: (s: string) => Run
  writes: string[]
  forgot: (ForgetOpts | undefined)[]
  registry: typeof WslCliRegistry | null
} = vi.hoisted(() => ({
  listed: [],
  lists: 0,
  started: [],
  launcher: 'C:\\Program Files\\Orca\\orca-ide.cmd',
  answer: () => ({ code: 0, stdout: '', stderr: '' }),
  writes: [],
  forgot: [],
  registry: null
}))

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async (spec: { args?: readonly string[] }) => {
    const script = (spec.args ?? []).join(' ')
    state.started.push(script)
    // ast-grep-ignore: test-no-real-time-wait -- fake clock; run must advance past act start
    await new Promise((r) => setTimeout(r, 50))
    return { signal: null, timedOut: false, ...state.answer(script) }
  }
}))
vi.mock('../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  getDefaultWslDistro: () => 'Ubuntu',
  listRunningWslDistrosAsync: (
    opts: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) => resolveRunningWslDistros(async () => ((state.lists += 1), [...state.listed]), opts)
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
      const p = state.launcher
      return {
        supported: Boolean(p),
        launcherPath: p,
        state: p ? 'installed' : 'unsupported',
        unsupportedReason: p ? null : 'launcher_missing',
        detail: p ? 'Installed' : 'The Windows Orca CLI launcher is missing.'
      }
    }
  }
}))
vi.mock('../cli/wsl/wsl-cli-registration-registry', async (importOriginal) => {
  const actual = await importOriginal<typeof WslCliRegistry>()
  state.registry = actual
  return {
    ...actual,
    recordWslCliRegistrationInstalled: async () => void state.writes.push('install'),
    recordWslCliRegistrationRemoved: async () => void state.writes.push('remove'),
    forgetWslCliRegistration: async (_d: string, _n: string, o?: ForgetOpts) =>
      void state.forgot.push(o)
  }
})
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => '/tmp/orca-cli-test'
}))

const platform = process.platform
const isProbe = (s: string) => s.includes('__ORCA_WSL_CAPTURE_BEGIN_')
const isWrite = (s: string) => s.includes('cat <<') || s.includes('mkdir -p')
const BRIDGE = getBridgePathFromCommandPath('/home/qa/.local/bin/orca-ide')
const KEEP = { keepOwnership: true }
const PENDING = { keepOwnership: true, pendingVerification: true }
const STOPPED = { supported: false, state: 'unsupported', unsupportedReason: 'wsl_unreachable' }

function answerBridge(s: string): Run {
  const n = isProbe(s) ? /__ORCA_WSL_CAPTURE_BEGIN_\s+([A-Za-z0-9_]+)__/.exec(s)?.[1] : null
  return ok(
    n
      ? `__ORCA_WSL_CAPTURE_BEGIN_${n}__/home/qa/.local/bin:/usr/bin\0/home/qa\0/usr/bin/env__ORCA_WSL_CAPTURE_END_${n}__`
      : s.includes('printf %s "$HOME"')
        ? '/home/qa'
        : s.includes('wslpath') || s.includes('case ":$PATH:"')
          ? 'yes'
          : s.includes(BRIDGE)
            ? buildWslBridgeScript()
            : s.includes('__ORCA_MISSING__')
              ? buildWslLauncher(LAUNCHER, BRIDGE)
              : ''
  )
}

const stopMidAct = (d: string, clear = true) => (
  noteWslDistroMayHaveStopped(d),
  clear ? setTimeout(() => (state.listed = []), 1_000) : undefined
)

function installAnswer(after?: (s: string) => Run | undefined): (s: string) => Run {
  let wrote = false
  return (s) =>
    isWrite(s)
      ? ((wrote = true), ok())
      : !wrote && s.includes('__ORCA_MISSING__')
        ? ok('__ORCA_MISSING__')
        : ((wrote ? after?.(s) : undefined) ?? answerBridge(s))
}

const handlers = new Map<string, IpcHandleListener>()
const call = (ch: string, args?: unknown) =>
  Promise.all([
    Promise.resolve(Reflect.apply(handlers.get(ch)!, undefined, [null, args])),
    vi.advanceTimersByTimeAsync(30_000)
  ]).then(([r]) => r)

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  registerCliHandlers({ handle: (ch, fn) => void handlers.set(ch, fn) })
})
afterAll(() => vi.useRealTimers())
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  Object.assign(state, { listed: [], lists: 0, started: [], launcher: LAUNCHER })
  state.writes = []
  state.forgot = []
  resetWslStoppedDistroHoldsForTests()
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  resetWslStoppedDistroHoldsForTests()
})

it('aborts status, install, and remove on mid-act terminate, preserves deleted-distro cleanup, and checks launch signals', async () => {
  const launched: string[] = []
  const stop = onWslDistroLaunchSignal((d) => launched.push(d))
  try {
    for (const [ch, args, d] of [
      ['cli:getWslInstallStatus', { distro: 'StStop', wakeWslDistro: true }, 'StStop'],
      ['cli:installWsl', { distro: 'InStop' }, 'InStop'],
      ['cli:removeWsl', { distro: 'RmStop' }, 'RmStop']
    ] as const) {
      Object.assign(state, { started: [], listed: [d] })
      state.answer = () => (stopMidAct(d), ok('/home/qa'))
      expect(await call(ch, args)).toMatchObject(STOPPED)
      expect(state.started).toHaveLength(1)
    }
    expect([launched, state.writes]).toEqual([[], []])

    const d = 'NoHostLauncher'
    Object.assign(state, { launcher: null, started: [] })
    holdWslDistroStopped(d)
    const t0 = performance.now()
    const rmRes = await call('cli:removeWsl', { distro: d })
    expect(rmRes).toMatchObject({ supported: false, unsupportedReason: 'launcher_missing' })
    await expect(call('cli:installWsl', { distro: d })).rejects.toThrow('launcher is missing')
    expect([state.started, launched, wasWslDistroWokenSince(d, t0)]).toEqual([[], [], false])
    expect(isWslDistroStoppedHeld(d)).toBe(true)

    Object.assign(state, { launcher: LAUNCHER, listed: ['Healthy'], started: [] })
    state.answer = installAnswer()
    const okRes = await call('cli:installWsl', { distro: 'Healthy' })
    expect(okRes).toMatchObject({ supported: true, state: 'installed' })
    expect(launched).toHaveLength(state.started.filter((s) => !isProbe(s)).length)
  } finally {
    stop()
  }
  Object.assign(state, { started: [], listed: ['Deleted'] })
  state.answer = () => ({
    code: 0xffffffff,
    stdout: 'There is no distribution with the supplied name.',
    stderr: ''
  })
  expect(await call('cli:removeWsl', { distro: 'Deleted' })).toMatchObject({
    state: 'not_installed'
  })
  expect([state.forgot.at(-1), state.started.length]).toEqual([{ keepOwnership: false }, 1])
})

it('completes silent-profile status on a running distro without an extra redundant final list', async () => {
  for (const [distro, wakeWslDistro] of [
    ['SilentWake', true],
    ['SilentPass', false]
  ] as const) {
    Object.assign(state, { listed: [distro], lists: 0 })
    let atFinal = -1
    state.answer = (s) =>
      isProbe(s)
        ? { code: 1, stdout: '', stderr: '' }
        : s.includes('__ORCA_MISSING__')
          ? ((atFinal = state.lists), ok('__ORCA_MISSING__'))
          : answerBridge(s)
    const res = await call('cli:getWslInstallStatus', { distro, wakeWslDistro })
    expect(res).toMatchObject({ supported: true, state: 'not_installed', pathConfigured: null })
    expect([atFinal > 0, state.lists]).toEqual([true, atFinal])
  }
})

it('handles final-step stops across status, install, and already-absent remove while keeping false alarms installed', async () => {
  for (const [distro, clear, exp] of [
    ['FinStStop', true, STOPPED],
    ['FinStFalse', false, { supported: true, state: 'installed' }]
  ] as const) {
    state.listed = [distro]
    state.answer = (s) => (s.includes(BRIDGE) && stopMidAct(distro, clear), answerBridge(s))
    expect(await call('cli:getWslInstallStatus', { distro, wakeWslDistro: true })).toMatchObject(
      exp
    )
  }
  state.listed = ['FinInStop']
  state.answer = installAnswer((s) => (s.includes(BRIDGE) && stopMidAct('FinInStop'), undefined))
  expect(await call('cli:installWsl', { distro: 'FinInStop' })).toMatchObject(STOPPED)
  expect([state.writes, state.forgot.at(-1)]).toEqual([[], PENDING])

  state.forgot = []
  state.listed = ['FinRmStop']
  state.answer = (s) =>
    s.includes('rm -f')
      ? (stopMidAct('FinRmStop'), ok())
      : s.includes('__ORCA_MISSING__')
        ? ok('__ORCA_MISSING__')
        : answerBridge(s)
  expect(await call('cli:removeWsl', { distro: 'FinRmStop' })).toMatchObject(STOPPED)
  expect([state.writes, state.forgot.at(-1)]).toEqual([[], KEEP])
})

it('invalidates freshness on interrupted writes (stopped or restarted) and keeps non-host first installs verifiable', async () => {
  for (const [ch, distro, up, want] of [
    ['cli:installWsl', 'IntInStop', false, PENDING],
    ['cli:installWsl', 'IntInUp', true, PENDING],
    ['cli:removeWsl', 'IntRmStop', false, KEEP],
    ['cli:removeWsl', 'IntRmUp', true, KEEP]
  ] as const) {
    Object.assign(state, { forgot: [], listed: [distro] })
    let wrote = false
    state.answer = (s) =>
      isWrite(s) || s.includes('rm -f')
        ? ((wrote = true), !up && stopMidAct(distro), ok())
        : wrote && up
          ? { code: 0xffffffff, stdout: '', stderr: 'verify boom' }
          : ch === 'cli:installWsl' && s.includes('__ORCA_MISSING__')
            ? ok('__ORCA_MISSING__')
            : answerBridge(s)
    await (up
      ? expect(call(ch, { distro })).rejects.toThrow('verify boom')
      : expect(call(ch, { distro })).resolves.toMatchObject(STOPPED))
    expect(state.forgot).toEqual([want])
  }

  const reg = state.registry!
  const dir = await mkdtemp(join(tmpdir(), 'orca-wsl-cli-reg-'))
  try {
    const t = { now: 10_000, currentTarget: LAUNCHER, appVersion: '1.0.0' }
    const cands = (all: string[], inspectableDistros: string[] = []) =>
      reg.getWslCliRegistrationCandidates(dir, all, { ...t, inspectableDistros })
    const rec = { target: LAUNCHER, appVersion: '1.0.0' }
    await reg.recordWslCliRegistrationObservations(
      dir,
      [
        { distro: 'Neg', inspected: true, managed: false },
        { distro: 'Reg', inspected: true, managed: true, reconciled: rec }
      ],
      { now: 10_000 }
    )
    expect(await cands(['Neg', 'Reg'], ['Neg'])).toEqual([])
    await Promise.all(['Neg', 'Reg'].map((d) => reg.forgetWslCliRegistration(dir, d, KEEP)))
    expect(await cands(['Neg', 'Reg'], ['Neg'])).toEqual(['Neg', 'Reg'])
    await reg.forgetWslCliRegistration(dir, 'NonHost', PENDING)
    const raw = JSON.parse(await readFile(join(dir, 'wsl-cli-registrations.json'), 'utf8'))
    expect([raw.registeredDistros.includes('NonHost'), await cands(['NonHost', 'Other'])]).toEqual([
      false,
      ['NonHost']
    ])
    const okRepair = { changed: false, managed: true, status: { state: 'installed' as const } }
    let created = 0
    let deferred = 0
    const reconcile = (up: string[]) =>
      reconcileManagedWslCliRegistrations({
        platform: 'win32',
        isPackaged: true,
        userDataPath: dir,
        appVersion: '1.0.0',
        listDistros: async () => ['NonHost', 'Other'],
        listOrcaHostDistros: () => [],
        getHostLauncherTarget: async () => LAUNCHER,
        listRunningDistros: async () => up,
        isDistroRunning: async (d) => up.includes(d),
        createInstaller: () => (
          (created += 1),
          { repairManagedRegistration: async () => okRepair }
        ),
        deferUntilRunning: () => void (deferred += 1)
      })
    expect([await reconcile([]), created, deferred]).toEqual([
      [{ distro: 'NonHost', outcome: 'deferred' }],
      0,
      1
    ])
    expect([await reconcile(['NonHost']), await cands(['NonHost'])]).toEqual([
      [{ distro: 'NonHost', outcome: 'unchanged', state: 'installed', managed: true }],
      []
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
