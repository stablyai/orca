import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as WslCliRegistry from '../cli/wsl/wsl-cli-registration-registry'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'
import { reconcileManagedWslCliRegistrations } from '../cli/wsl/wsl-cli-registration-reconciliation'
import * as distroGate from '../wsl/discovery/wsl-background-distro-gate'
import { onWslDistroLaunchSignal } from '../wsl/discovery/wsl-distro-launch-signal'
import { resolveRunningWslDistros } from '../wsl/discovery/wsl-running-distro-cache'
import * as stopHold from '../wsl/filesystem/wsl-stopped-distro-hold'
import * as scripts from '../cli/wsl/wsl-cli-scripts'
import type { IpcHandleListener } from './lazy-ipc-group'
import { registerCliHandlers } from './cli'

type Run = { code: number | null; stdout: string; stderr: string }
type ForgetOpts = { keepOwnership?: boolean; pendingVerification?: boolean }
type State = {
  listed: string[]
  lists: number
  started: string[]
  launcher: string | null
  answer: (s: string) => Run
  writes: string[]
  forgot: (ForgetOpts | undefined)[]
  registry: typeof WslCliRegistry | null
}
const LAUNCHER = 'C:\\Program Files\\Orca\\orca-ide.cmd'
const ok = (stdout = ''): Run => ({ code: 0, stdout, stderr: '' })
const state: State = vi.hoisted(() => ({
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
vi.mock('@orca/process-host', async (orig) => ({
  ...(await orig<typeof ProcessHost>()),
  runProcess: async (spec: { args?: readonly string[] }) => {
    const s = (spec.args ?? []).join(' ')
    state.started.push(s)
    // ast-grep-ignore: test-no-real-time-wait -- fake clock; run must advance past act start
    await new Promise((r) => setTimeout(r, 50))
    return { signal: null, timedOut: false, ...state.answer(s) }
  }
}))
vi.mock('../wsl/discovery/distro-catalog', async (orig) => ({
  ...(await orig<typeof DistroCatalog>()),
  getDefaultWslDistro: () => 'Ubuntu',
  listRunningWslDistrosAsync: (o: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]) =>
    resolveRunningWslDistros(async () => ((state.lists += 1), [...state.listed]), o)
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
vi.mock('../cli/wsl/wsl-cli-registration-registry', async (orig) => {
  const actual = await orig<typeof WslCliRegistry>()
  state.registry = actual
  const push = (w: string) => async () => void state.writes.push(w)
  return {
    ...actual,
    recordWslCliRegistrationInstalled: push('install'),
    recordWslCliRegistrationRemoved: push('remove'),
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
const BRIDGE = scripts.getBridgePathFromCommandPath('/home/qa/.local/bin/orca-ide')
const MISS = '__ORCA_MISSING__'
const KEEP = { keepOwnership: true }
const PENDING = { ...KEEP, pendingVerification: true }
const INSTALLED = { supported: true, state: 'installed' }
const STOPPED = { supported: false, state: 'unsupported', unsupportedReason: 'wsl_unreachable' }
const CH = { st: 'cli:getWslInstallStatus', ins: 'cli:installWsl', rm: 'cli:removeWsl' } as const

function answerBridge(s: string): Run {
  const n = isProbe(s) ? /__ORCA_WSL_CAPTURE_BEGIN_\s+([A-Za-z0-9_]+)__/.exec(s)?.[1] : null
  const env = `/home/qa/.local/bin:/usr/bin\0/home/qa\0/usr/bin/env`
  return ok(
    n
      ? `__ORCA_WSL_CAPTURE_BEGIN_${n}__${env}__ORCA_WSL_CAPTURE_END_${n}__`
      : s.includes('printf %s "$HOME"')
        ? '/home/qa'
        : s.includes('wslpath') || s.includes('case ":$PATH:"')
          ? 'yes'
          : s.includes(BRIDGE)
            ? scripts.buildWslBridgeScript()
            : s.includes(MISS)
              ? scripts.buildWslLauncher(LAUNCHER, BRIDGE)
              : ''
  )
}

const stopMidAct = (d: string, clear = true) => (
  distroGate.noteWslDistroMayHaveStopped(d),
  clear ? setTimeout(() => (state.listed = []), 1_000) : undefined
)
const installAnswer = (after?: (s: string) => Run | undefined): ((s: string) => Run) => {
  let wrote = false
  return (s) =>
    isWrite(s)
      ? ((wrote = true), ok())
      : !wrote && s.includes(MISS)
        ? ok(MISS)
        : ((wrote ? after?.(s) : undefined) ?? answerBridge(s))
}
const handlers = new Map<string, IpcHandleListener>()
const call = (ch: string, args?: unknown) =>
  Promise.all([
    Promise.resolve(Reflect.apply(handlers.get(ch)!, undefined, [null, args])),
    vi.advanceTimersByTimeAsync(30_000)
  ]).then(([r]) => r)
const setState = (patch: Partial<typeof state>) => Object.assign(state, patch)

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  registerCliHandlers({ handle: (ch, fn) => void handlers.set(ch, fn) })
})
afterAll(() => vi.useRealTimers())
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  setState({ listed: [], lists: 0, started: [], launcher: LAUNCHER, writes: [], forgot: [] })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  stopHold.resetWslStoppedDistroHoldsForTests()
})

it('aborts status, install, and remove on mid-act terminate, preserves deleted-distro cleanup, and checks launch signals', async () => {
  const launched: string[] = []
  const stop = onWslDistroLaunchSignal((d) => launched.push(d))
  try {
    for (const [ch, args, d] of [
      [CH.st, { distro: 'StStop', wakeWslDistro: true }, 'StStop'],
      [CH.ins, { distro: 'InStop' }, 'InStop'],
      [CH.rm, { distro: 'RmStop' }, 'RmStop']
    ] as const) {
      setState({ started: [], listed: [d], answer: () => (stopMidAct(d), ok('/home/qa')) })
      expect(await call(ch, args)).toMatchObject(STOPPED)
      expect(state.started).toHaveLength(1)
    }
    expect([launched, state.writes]).toEqual([[], []])

    const d = 'NoHostLauncher'
    setState({ launcher: null, started: [] })
    stopHold.holdWslDistroStopped(d)
    const t0 = performance.now()
    const miss = { supported: false, unsupportedReason: 'launcher_missing' }
    expect(await call(CH.rm, { distro: d })).toMatchObject(miss)
    await expect(call(CH.ins, { distro: d })).rejects.toThrow('launcher is missing')
    const h = [state.started.length, launched.length, distroGate.wasWslDistroWokenSince(d, t0)]
    expect([...h, stopHold.isWslDistroStoppedHeld(d)]).toEqual([0, 0, false, true])
    setState({ launcher: LAUNCHER, listed: ['Healthy'], started: [], answer: installAnswer() })
    expect(await call(CH.ins, { distro: 'Healthy' })).toMatchObject(INSTALLED)
    expect(launched).toHaveLength(state.started.filter((s) => !isProbe(s)).length)
  } finally {
    stop()
  }
  const gone = { ...ok('There is no distribution with the supplied name.'), code: 0xffffffff }
  setState({ started: [], listed: ['Deleted'], answer: () => gone })
  expect(await call(CH.rm, { distro: 'Deleted' })).toMatchObject({ state: 'not_installed' })
  expect([state.forgot.at(-1), state.started.length]).toEqual([{ keepOwnership: false }, 1])
})

it('completes silent-profile status without an extra final list and handles final-step stops', async () => {
  for (const [distro, wakeWslDistro] of [
    ['SilentWake', true],
    ['SilentPass', false]
  ] as const) {
    let atFinal = -1
    const ans = (s: string) =>
      isProbe(s)
        ? { ...ok(), code: 1 }
        : s.includes(MISS)
          ? ((atFinal = state.lists), ok(MISS))
          : answerBridge(s)
    setState({ listed: [distro], lists: 0, answer: ans })
    const res = await call(CH.st, { distro, wakeWslDistro })
    expect(res).toMatchObject({ supported: true, state: 'not_installed', pathConfigured: null })
    expect([atFinal > 0, state.lists]).toEqual([true, atFinal])
  }
  for (const [distro, clear, exp] of [
    ['FinStStop', true, STOPPED],
    ['FinStFalse', false, INSTALLED]
  ] as const) {
    const finSt = (s: string) => (s.includes(BRIDGE) && stopMidAct(distro, clear), answerBridge(s))
    setState({ listed: [distro], answer: finSt })
    expect(await call(CH.st, { distro, wakeWslDistro: true })).toMatchObject(exp)
  }
  const finIn = installAnswer((s) => (s.includes(BRIDGE) && stopMidAct('FinInStop'), undefined))
  setState({ listed: ['FinInStop'], answer: finIn })
  expect(await call(CH.ins, { distro: 'FinInStop' })).toMatchObject(STOPPED)
  expect([state.writes, state.forgot.at(-1)]).toEqual([[], PENDING])
  const finRm = (s: string) =>
    s.includes('rm -f')
      ? (stopMidAct('FinRmStop'), ok())
      : s.includes(MISS)
        ? ok(MISS)
        : answerBridge(s)
  setState({ forgot: [], listed: ['FinRmStop'], answer: finRm })
  expect(await call(CH.rm, { distro: 'FinRmStop' })).toMatchObject(STOPPED)
  expect([state.writes, state.forgot.at(-1)]).toEqual([[], KEEP])
})

it('invalidates freshness on interrupted writes (stopped or restarted) and keeps non-host first installs verifiable', async () => {
  for (const [ch, distro, up, want] of [
    [CH.ins, 'IntInStop', false, PENDING],
    [CH.ins, 'IntInUp', true, PENDING],
    [CH.rm, 'IntRmStop', false, KEEP],
    [CH.rm, 'IntRmUp', true, KEEP]
  ] as const) {
    let wrote = false
    const ans = (s: string) =>
      isWrite(s) || s.includes('rm -f')
        ? ((wrote = true), !up && stopMidAct(distro), ok())
        : wrote && up
          ? { code: 0xffffffff, stdout: '', stderr: 'verify boom' }
          : ch === CH.ins && s.includes(MISS)
            ? ok(MISS)
            : answerBridge(s)
    setState({ forgot: [], listed: [distro], answer: ans })
    const p = call(ch, { distro })
    await (up
      ? expect(p).rejects.toThrow('verify boom')
      : expect(p).resolves.toMatchObject(STOPPED))
    expect(state.forgot).toEqual([want])
  }
  const reg = state.registry!
  const dir = await mkdtemp(join(tmpdir(), 'orca-wsl-cli-reg-'))
  try {
    const t = { now: 10_000, currentTarget: LAUNCHER, appVersion: '1.0.0' }
    const cands = (all: string[], inspectableDistros: string[] = []) =>
      reg.getWslCliRegistrationCandidates(dir, all, { ...t, inspectableDistros })
    const rec = { target: LAUNCHER, appVersion: '1.0.0' }
    const obs = [
      { distro: 'Neg', inspected: true, managed: false },
      { distro: 'Reg', inspected: true, managed: true, reconciled: rec }
    ]
    await reg.recordWslCliRegistrationObservations(dir, obs, { now: 10_000 })
    expect(await cands(['Neg', 'Reg'], ['Neg'])).toEqual([])
    await Promise.all(['Neg', 'Reg'].map((d) => reg.forgetWslCliRegistration(dir, d, KEEP)))
    expect(await cands(['Neg', 'Reg'], ['Neg'])).toEqual(['Neg', 'Reg'])
    await reg.forgetWslCliRegistration(dir, 'NonHost', PENDING)
    const raw = JSON.parse(await readFile(join(dir, 'wsl-cli-registrations.json'), 'utf8'))
    const nonHost = await cands(['NonHost', 'Other'])
    expect([raw.registeredDistros.includes('NonHost'), nonHost]).toEqual([false, ['NonHost']])
    const okRepair = { changed: false, managed: true, status: { state: 'installed' as const } }
    let [created, deferred] = [0, 0]
    const make = () => ((created += 1), { repairManagedRegistration: async () => okRepair })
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
        createInstaller: make,
        deferUntilRunning: () => void (deferred += 1)
      })
    const def = await reconcile([])
    expect([def, created, deferred]).toEqual([[{ distro: 'NonHost', outcome: 'deferred' }], 0, 1])
    const exp = [{ distro: 'NonHost', outcome: 'unchanged', state: 'installed', managed: true }]
    expect([await reconcile(['NonHost']), await cands(['NonHost'])]).toEqual([exp, []])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
