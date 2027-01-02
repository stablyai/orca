import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'
import type * as AzCliAccessToken from '../azure-devops/az-cli-access-token'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { installBackendWslReask } from '../backend/backend-wsl-reask-ipc-registration'
import * as gate from '../wsl/discovery/wsl-background-distro-gate'
import * as execGate from '../wsl/discovery/wsl-background-exec-gate'
import { onWslDistroLaunchSignal } from '../wsl/discovery/wsl-distro-launch-signal'
import { wslStopConfirmFloor } from '../wsl/discovery/wsl-distro-stop-window'
import { resolveRunningWslDistros } from '../wsl/discovery/wsl-running-distro-cache'
import { isWslUserActFor } from '../wsl/discovery/wsl-user-act-scope'
import { runAsWslUserAct } from '../wsl/filesystem/wsl-unc-access-gate'
import * as guestEnv from '../wsl/execution/wsl-guest-environment'
import { runWslProcess } from '../wsl/execution/wsl-runner'
import type { IpcHandleListener } from '../ipc/lazy-ipc-group'
import { registerPreflightHandlers } from '../ipc/preflight/preflight'
import { _resetPreflightCache, runPreflightCheck } from './agent-detection'
import { detectWslCommandsOnPath } from './preflight-wsl-agent-detection'

type Run = { code: number | null; stdout: string; stderr: string; timedOut?: boolean }
const wsl = vi.hoisted(() => {
  const state: {
    listed: string[] | 'fails'
    installed: string[]
    lxss: { registrations: { id: string; distro: string }[]; defaultId: string } | null
    lists: { count: number; open: number; mostOpen: number }
    started: string[]
    delay: number
    answer: (script: string, signal?: AbortSignal) => Run
  } = {
    listed: [],
    installed: [],
    lxss: null,
    lists: { count: 0, open: 0, mostOpen: 0 },
    started: [],
    delay: 50,
    answer: () => ({ code: 0, stdout: '', stderr: '' })
  }
  return state
})

// Only wsl.exe is faked: the runner, the PATH probe, the running-list cache and the gate are real.
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async (spec: { args?: readonly string[]; signal?: AbortSignal }) => {
    const script = (spec.args ?? []).join(' ')
    wsl.started.push(script)
    // ast-grep-ignore: test-no-real-time-wait -- fake clock; a run must take time, or a list from before it counts as fresh
    await new Promise((resolve) => setTimeout(resolve, wsl.delay))
    return { signal: null, timedOut: false, ...wsl.answer(script, spec.signal) }
  }
}))
vi.mock('../wsl/discovery/wsl-distro-registry-id', () => ({
  readLxssRegistry: async () => wsl.lxss
}))
vi.mock('../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listWslDistrosAsync: async () => [...wsl.installed],
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) =>
    resolveRunningWslDistros(async () => {
      wsl.lists.count += 1
      wsl.lists.open += 1
      wsl.lists.mostOpen = Math.max(wsl.lists.mostOpen, wsl.lists.open)
      const listed = wsl.listed
      // ast-grep-ignore: test-no-real-time-wait -- fake clock; overlapping lists only show if one takes time
      await new Promise((resolve) => setTimeout(resolve, 50))
      wsl.lists.open -= 1
      if (listed === 'fails') {
        throw new Error('wsl.exe did not answer')
      }
      return [...listed]
    }, options)
}))
vi.mock('../wsl/execution/wsl-executable-path', () => ({
  resolveWslExecutablePathAsync: async () => 'wsl.exe'
}))
vi.mock('../wsl/execution/wsl-interop-spawn-directory', () => ({
  resolveWslInteropSpawnCwdAsync: async () => undefined
}))
// The Azure DevOps status reads the host's own az login, which is not a WSL command.
vi.mock('../azure-devops/az-cli-access-token', async (importOriginal) => ({
  ...(await importOriginal<typeof AzCliAccessToken>()),
  getAzCliAzureDevOpsAccessToken: async () => null
}))

const platform = process.platform
const killed: Run = { code: 1, stdout: '', stderr: '' }
const CLAUDE_FOUND = { code: 0, stdout: '__ORCA_AGENT_PATH__claude\t/usr/bin/claude\n', stderr: '' }
const hostFail = (code: number | null, stderr = ''): Run => ({ code, stdout: '', stderr })
const pinDefault = (d: string) => ({ registrations: [{ id: '{d}', distro: d }], defaultId: '{d}' })
const stopAfter = (ms: number, run: Run) => () => (setTimeout(() => (wsl.listed = []), ms), run)
const { mayStartWslExec, runAsWslExecUserAct } = execGate
const detectDistro = (distro?: string) =>
  runAsWslExecUserAct(distro, () => detectWslCommandsOnPath(distro ? { distro } : {}, ['claude']))
const runNone = (distro: string, script: string, gated = false, signal?: AbortSignal) => {
  const canStart = gated ? () => mayStartWslExec(distro) : undefined
  return runWslProcess({ distro, loginPath: 'none', script, signal, canStart })
}
const withSignals = async (
  run: (launched: string[], stops: BackendRuntimeCoreIpcHostParams[]) => Promise<void>
) => {
  const [launched, stops] = [Array<string>(), Array<BackendRuntimeCoreIpcHostParams>()]
  const stopL = onWslDistroLaunchSignal((d) => launched.push(d))
  const stopThrow = gate.onWslDistroGateNote(() => {
    throw new Error('gate listener boom')
  })
  const stopB = installBackendWslReask({
    registrar: { on: () => {}, removeListener: () => {} },
    callHost: async () => false,
    notifyHost: async (p) => void stops.push(p)
  })
  return run(launched, stops).finally(() => (stopL(), stopThrow(), stopB()))
}
const setWsl = (patch: Partial<typeof wsl>) => Object.assign(wsl, patch)
const stoppedErr = (distro: string) => ({ reason: { code: 'WSL_DISTRO_STOPPED', distro } })
const nonProbes = () => wsl.started.filter((s) => !isPathProbe(s))
const probes = () => wsl.started.filter(isPathProbe).length
const adv = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const settleAll = <T>(ps: Promise<T>[], ms = 30_000) =>
  Promise.all([Promise.allSettled(ps), adv(ms)]).then(([r]) => r)
const hasStop = (stops: BackendRuntimeCoreIpcHostParams[], distro: string) =>
  expect(
    stops.filter((p) => p.op === 'wslDistroMayHaveStopped' && p.distro === distro && !p.seen)
  ).toEqual([{ op: 'wslDistroMayHaveStopped', distro, observedMonotonicMs: expect.any(Number) }])
const isPathProbe = (script: string): boolean => script.includes('__ORCA_WSL_CAPTURE_BEGIN_')

function answerPathProbe(script: string): Run {
  const nonce = /__ORCA_WSL_CAPTURE_BEGIN_\s+([A-Za-z0-9_]+)__/.exec(script)?.[1]
  return {
    code: 0,
    stdout: `__ORCA_WSL_CAPTURE_BEGIN_${nonce}__/usr/bin\0/home/u\0/usr/bin/env__ORCA_WSL_CAPTURE_END_${nonce}__`,
    stderr: ''
  }
}

async function settle<T>(work: Promise<T>): Promise<PromiseSettledResult<T>> {
  const [result] = await Promise.all([
    Promise.allSettled([work]).then(([settled]) => settled),
    vi.advanceTimersByTimeAsync(30_000)
  ])
  return result
}

// One clock for all tests: the running-list cache outlives each of them.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
})
afterAll(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  wsl.started = []
  wsl.installed = []
  wsl.lxss = null
  wsl.delay = 50
  wsl.lists = { count: 0, open: 0, mostOpen: 0 }
  _resetPreflightCache()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it('lists again after a silent end: a cut-off run starts nothing later, a silent tool costs one list', async () => {
  const distro = 'CutOff'
  const ask = async () =>
    (await Promise.all([execGate.blockedWslDistroForExec(distro), adv(1_000)]))[0]
  setWsl({ listed: [distro], answer: () => killed })
  expect(await ask()).toBeNull()
  for (const [listed, answer] of [
    [[distro], null],
    [[], { distro, state: 'stopped' }]
  ] as const) {
    const { count } = wsl.lists
    await Promise.all([runNone(distro, 'usage'), adv(1_000)])
    setWsl({ listed: [...listed] })
    expect([await ask(), await ask(), wsl.lists.count]).toEqual([answer, answer, count + 1])
  }
})

it('trusts a list from right after a silent end only for the stop window', async () => {
  const distro = 'StillListed'
  const ask = async () =>
    (await Promise.all([execGate.blockedWslDistroForExec(distro), adv(1_000)]))[0]
  setWsl({ listed: [distro], answer: stopAfter(2_000, killed) })
  await Promise.all([runNone(distro, 'usage'), adv(100)])
  expect(await ask()).toBeNull()
  await adv(5_000)
  expect(await ask()).toEqual({ distro, state: 'stopped' })
})

it('starts nothing after a stop during the PATH probe, though WSL still lists the distro', async () => {
  wsl.listed = ['Probe']
  wsl.answer = () => {
    setTimeout(() => (wsl.listed = []), 1_000)
    return killed
  }

  const result = await settle(detectWslCommandsOnPath({ distro: 'Probe' }, ['claude']))

  expect(result).toMatchObject({ reason: { code: 'WSL_DISTRO_STOPPED', distro: 'Probe' } })
  expect(wsl.started.filter((script) => !isPathProbe(script))).toEqual([])
})

it('reports a stop that ends the detection itself, not an empty agent list', async () => {
  wsl.listed = ['Detect']
  wsl.answer = (script) => {
    if (isPathProbe(script)) {
      return answerPathProbe(script)
    }
    setTimeout(() => (wsl.listed = []), 1_000)
    return killed
  }

  const result = await settle(detectWslCommandsOnPath({ distro: 'Detect' }, ['claude']))

  expect(result).toMatchObject({ reason: { code: 'WSL_DISTRO_STOPPED' } })
})

it('asks for no sign-in in a distro that stopped after the version checks, and keeps no answer', async () => {
  const context = { wslDistro: 'Check' }
  wsl.listed = ['Check']
  wsl.answer = (script) => {
    if (isPathProbe(script)) {
      return answerPathProbe(script)
    }
    wsl.listed = []
    return { code: 0, stdout: '', stderr: '' }
  }
  expect(await settle(runPreflightCheck(false, context))).toMatchObject({
    reason: { code: 'WSL_DISTRO_STOPPED' }
  })
  expect(wsl.started.some((script) => script.includes('auth status'))).toBe(false)

  wsl.listed = ['Check']
  wsl.answer = (script) =>
    isPathProbe(script) ? answerPathProbe(script) : { code: 0, stdout: 'Logged in', stderr: '' }
  const again = runAsWslExecUserAct('Check', () => runPreflightCheck(false, context))
  expect(await settle(again)).toMatchObject({
    value: { git: { installed: true }, gh: { installed: true, authenticated: true } }
  })
})

it('still starts a stopped distro for the user', async () => {
  wsl.listed = []
  wsl.answer = (script) =>
    isPathProbe(script)
      ? answerPathProbe(script)
      : { code: 0, stdout: '__ORCA_AGENT_PATH__claude\t/usr/bin/claude\n', stderr: '' }

  const result = await settle(
    runAsWslExecUserAct('Click', () => detectWslCommandsOnPath({ distro: 'Click' }, ['claude']))
  )

  expect(result).toMatchObject({ value: new Set(['claude']) })
})

// Without a limit every re-ask took the silent tool for another stop: 358 starts in ten minutes.
it('answers for a running distro whose git always fails silently', async () => {
  const context = { wslDistro: 'Silent' }
  wsl.listed = ['Silent']
  wsl.answer = (script) =>
    isPathProbe(script)
      ? answerPathProbe(script)
      : { code: script.includes('git') ? 1 : 0, stdout: '', stderr: '' }

  for (let check = 0; check < 3; check += 1) {
    _resetPreflightCache()
    expect(await settle(runPreflightCheck(false, context))).toMatchObject({
      value: { git: { installed: false }, gh: { installed: true, authenticated: true } }
    })
  }
  // One PATH read, then five commands per check.
  expect(wsl.started).toHaveLength(16)
})

it.each(['PATH probe', 'detection'])(
  'sees the second of two stops that end the %s',
  async (cut) => {
    const distro = `Twice ${cut}`
    wsl.answer = (script) => {
      if (cut === 'detection' && isPathProbe(script)) {
        return answerPathProbe(script)
      }
      setTimeout(() => (wsl.listed = []), 1_000)
      return killed
    }
    for (let stop = 0; stop < 2; stop += 1) {
      wsl.listed = [distro]
      const result = await settle(detectWslCommandsOnPath({ distro }, ['claude']))
      expect(result).toMatchObject({ reason: { code: 'WSL_DISTRO_STOPPED' } })
    }
    // Nothing runs after the cut: one probe per stop, or one shared probe and one lookup per stop.
    expect(wsl.started).toHaveLength(cut === 'detection' ? 3 : 2)
  }
)

it('sees a distro started outside Orca when agents are asked for, and starts nothing itself', async () => {
  let detect: IpcHandleListener = () => 'never registered'
  registerPreflightHandlers(undefined, {
    handle: (channel, listener) => {
      detect = channel === 'preflight:detectAgents' ? listener : detect
    }
  })
  const ask = async (): Promise<unknown> =>
    Reflect.apply(detect, undefined, [null, { wslDistro: 'Outside' }])
  const stopped = { reason: { code: 'WSL_DISTRO_STOPPED', distro: 'Outside' } }
  wsl.answer = (script) =>
    isPathProbe(script)
      ? answerPathProbe(script)
      : { code: 0, stdout: '__ORCA_AGENT_PATH__claude\t/usr/bin/claude\n', stderr: '' }

  wsl.listed = []
  expect(await settle(ask())).toMatchObject(stopped)
  expect(wsl.lists.count).toBe(1)

  // Every open menu asks; the list is shared, never run side by side.
  expect(await settle(Promise.allSettled([ask(), ask(), ask()]))).toMatchObject({
    value: [stopped, stopped, stopped]
  })
  expect(wsl.lists.mostOpen).toBe(1)
  expect(wsl.lists.count).toBeLessThanOrEqual(3)

  // WSL stops answering for longer than the 60 s "stopped" is held.
  wsl.listed = 'fails'
  for (let minute = 0; minute < 3; minute += 1) {
    expect(await settle(ask())).toMatchObject(stopped)
    await vi.advanceTimersByTimeAsync(60_000)
  }
  // A registry query runs no distro.
  expect(wsl.started.filter((script) => !script.startsWith('query '))).toEqual([])

  wsl.listed = ['Outside']
  expect(await settle(ask())).toMatchObject({ value: ['claude'] })
})

it('records stop on host failure and unasked null kill, but not on normal exit 1, timeout, or abort', async () => {
  await withSignals(async (launched, stops) => {
    for (const [d, code] of [
      ['HostFail', 0xffffffff],
      ['UnaskedNull', null]
    ] as const) {
      setWsl({ started: [], listed: [d], answer: stopAfter(1_000, hostFail(code)) })
      const act = runAsWslExecUserAct(d, async () => {
        await runNone(d, 'printf ok', true)
        expect(isWslUserActFor(d)).toBe(false)
        await runNone(d, 'printf second', true)
      })
      expect([await settle(act), wsl.started.length]).toMatchObject([stoppedErr(d), 1])
      hasStop(stops, d)
    }
    expect(launched).toEqual([])
    const [t, ctrl] = ['TimeoutAndAbort', new AbortController()]
    setWsl({ started: [], listed: [t] })
    const res = await settle(
      runAsWslExecUserAct(t, async () => {
        wsl.answer = () => ({ ...hostFail(null), timedOut: true })
        await runNone(t, 'sleep 10')
        expect(isWslUserActFor(t)).toBe(true)
        wsl.answer = () => (ctrl.abort(), hostFail(null))
        await runNone(t, 'sleep 10', false, ctrl.signal)
        expect([isWslUserActFor(t), launched]).toEqual([true, []])
      })
    )
    expect([res.status, wsl.started.length]).toEqual(['fulfilled', 2])
    setWsl({ started: [], listed: ['NormalExit1'], answer: () => killed })
    const okAct = runAsWslExecUserAct('NormalExit1', async () => {
      const c1 = (await runNone('NormalExit1', 'test -f /nope', true)).code
      expect([c1, isWslUserActFor('NormalExit1')]).toEqual([1, true])
      return (await runNone('NormalExit1', 'printf ok', true)).code
    })
    expect(await settle(okAct)).toMatchObject({ value: 1 })
    expect([wsl.started.length, launched.includes('NormalExit1')]).toEqual([2, true])
  })
})
it('revokes a user act on login-probe host failure or unexpected kill even after prior silent profile exit 1', async () => {
  for (const [d, kill] of [
    ['ProbeHostFailAfterSilent', hostFail(0xffffffff, 'wsl.exe failed')],
    ['ProbeNullAfterSilent', hostFail(null)]
  ] as const) {
    await withSignals(async (launched, stops) => {
      setWsl({ started: [], listed: [d], answer: (s) => (isPathProbe(s) ? killed : CLAUDE_FOUND) })
      const first = await settle(detectWslCommandsOnPath({ distro: d }, ['claude']))
      expect([first, stops]).toEqual([expect.objectContaining({ value: new Set(['claude']) }), []])
      await adv(6_000)
      launched.length = 0
      setWsl({ started: [], answer: stopAfter(1_000, kill) })
      expect(await settle(detectDistro(d))).toMatchObject(stoppedErr(d))
      expect([nonProbes(), launched]).toEqual([[], []])
      hasStop(stops, d)
    })
  }
})
it('revokes default-distro preflight on definitive kills, shares unresolved probe deaths, and preserves silent profile fallback', async () => {
  await withSignals(async (launched, stops) => {
    const reset = (lxss: typeof wsl.lxss, listed: string[], answer?: typeof wsl.answer) => (
      guestEnv.invalidateWslGuestEnvironment(undefined),
      (launched.length = stops.length = 0),
      setWsl({ lxss, installed: [], listed, started: [], ...(answer ? { answer } : {}) })
    )
    for (const pin of [true, false]) {
      reset(pin ? pinDefault('DefaultSilentOk') : null, pin ? ['DefaultSilentOk'] : [])
      wsl.answer = (s) => (isPathProbe(s) ? killed : CLAUDE_FOUND)
      let [before, finishedAt] = [performance.now(), 0]
      const res = await settle(detectDistro().finally(() => (finishedAt = performance.now())))
      expect(res).toMatchObject({ value: new Set(['claude']) })
      expect([nonProbes().length, finishedAt - before < 1_000]).toEqual([1, true])
    }
    reset(pinDefault('PinnedDefault'), ['PinnedDefault'], stopAfter(1_000, hostFail(0xffffffff)))
    const pinnedAt = performance.now()
    expect(await settle(detectDistro())).toMatchObject(stoppedErr('PinnedDefault'))
    const pWoken = gate.wasWslDistroWokenSince('PinnedDefault', pinnedAt)
    expect([nonProbes(), pWoken, launched]).toEqual([[], false, []])
    hasStop(stops, 'PinnedDefault')
    for (const kill of [hostFail(0xffffffff), hostFail(null)]) {
      reset(null, [], () => kill)
      const t0 = performance.now()
      const shared = () =>
        runAsWslExecUserAct(undefined, () => {
          const p = detectWslCommandsOnPath({}, ['claude'])
          return ((wsl.lxss = pinDefault('LateResolvedDefault')), p)
        })
      const unv = { reason: { code: 'WSL_DISTRO_UNVERIFIABLE' } }
      expect(await settleAll([shared(), shared()], 1_000)).toMatchObject([unv, unv])
      const late = gate.wasWslDistroWokenSince('LateResolvedDefault', t0)
      expect([probes(), nonProbes(), launched, late]).toEqual([1, [], [], false])
      setWsl({ lxss: null, answer: () => CLAUDE_FOUND })
      expect(await settle(detectDistro())).toMatchObject({ value: new Set(['claude']) })
    }
  })
})
it('clears default-distro silent preflight failure, enforces unguarded gates, and timestamps delayed probe stops', async () => {
  guestEnv.invalidateWslGuestEnvironment(undefined)
  const [d, u] = ['PinnedSilentClear', 'UnguardedMultiStep']
  const silentAns = (s: string) => (isPathProbe(s) ? answerPathProbe(s) : killed)
  setWsl({ lxss: pinDefault(d), listed: [d], answer: silentAns })
  expect(await settle(detectDistro())).toMatchObject({ value: new Set() })
  wsl.answer = () => CLAUDE_FOUND
  expect(await settle(detectDistro())).toMatchObject({ value: new Set(['claude']) })
  await adv(61_000)
  wsl.answer = stopAfter(1_000, killed)
  expect(await settle(detectDistro())).toMatchObject(stoppedErr(d))
  setWsl({ listed: [u], started: [], answer: stopAfter(1_000, hostFail(0xffffffff)) })
  const act = runAsWslUserAct(u, async () => {
    await runNone(u, 'printf plugin-metadata')
    await runNone(u, 'printf mandatory-scan')
  })
  expect([await settle(act), wsl.started.length]).toMatchObject([stoppedErr(u), 1])
  await withSignals(async (launched, stops) => {
    const [dp, sp, t0] = ['DelayedProbe', 'SharedNamedProbe', performance.now()]
    setWsl({ started: [], listed: [dp], delay: 3_500, answer: () => hostFail(0xffffffff) })
    const delayed = guestEnv.getWslGuestEnvironment(dp, 4_000, {
      program: 'wsl.exe',
      cwd: undefined
    })
    await adv(1_000)
    const newerAt = performance.now()
    const newer = runAsWslExecUserAct(dp, async () => {
      await delayed
      return [isWslUserActFor(dp), wslStopConfirmFloor(dp)] as const
    })
    const [kept, floor] = (await Promise.all([newer, adv(2_500)]))[0]
    const got = [kept, floor, launched, gate.wasWslDistroWokenSince(dp, newerAt)]
    expect(got).toEqual([true, t0 + 8_500, [dp], true])
    hasStop(stops, dp)
    await adv(2_500)
    setTimeout(() => (wsl.listed = []), 1_000)
    const bg = execGate.blockedWslDistroForExec(dp, { fresh: true })
    expect((await Promise.all([bg, adv(3_000)]))[0]).toEqual({ distro: dp, state: 'stopped' })
    launched.length = stops.length = 0
    setWsl({ started: [], listed: [sp], delay: 50, answer: stopAfter(1_000, hostFail(0xffffffff)) })
    const first = detectDistro(sp)
    await adv(20)
    expect(await settleAll([first, detectDistro(sp)])).toMatchObject([
      stoppedErr(sp),
      stoppedErr(sp)
    ])
    expect([probes(), nonProbes(), launched]).toEqual([1, [], []])
    hasStop(stops, sp)
  })
})
