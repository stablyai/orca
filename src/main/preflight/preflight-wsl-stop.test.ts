import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'
import { wasWslDistroWokenSince } from '../wsl/discovery/wsl-background-distro-gate'
import { mayStartWslExec, runAsWslExecUserAct } from '../wsl/discovery/wsl-background-exec-gate'
import { onWslDistroLaunchSignal } from '../wsl/discovery/wsl-distro-launch-signal'
import { resolveRunningWslDistros } from '../wsl/discovery/wsl-running-distro-cache'
import { isWslUserActFor } from '../wsl/discovery/wsl-user-act-scope'
import { runAsWslUserAct } from '../wsl/filesystem/wsl-unc-access-gate'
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
    answer: (script: string, signal?: AbortSignal) => Run
  } = {
    listed: [],
    installed: [],
    lxss: null,
    lists: { count: 0, open: 0, mostOpen: 0 },
    started: [],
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
    await new Promise((resolve) => setTimeout(resolve, 50))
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

const platform = process.platform
const killed: Run = { code: 1, stdout: '', stderr: '' }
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
  wsl.lists = { count: 0, open: 0, mostOpen: 0 }
  _resetPreflightCache()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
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
  const launched: string[] = []
  const stopLaunch = onWslDistroLaunchSignal((d) => launched.push(d))
  try {
    // Host failure (0xffffffff) and unasked null kill both revoke the act and block the next step.
    for (const [distro, outcome] of [
      ['HostFail', { code: 0xffffffff, stdout: '', stderr: '' }],
      ['UnaskedNull', { code: null, stdout: '', stderr: '' }]
    ] as const) {
      wsl.started = []
      wsl.listed = [distro]
      wsl.answer = () => {
        setTimeout(() => (wsl.listed = []), 1_000)
        return outcome
      }
      const failedAct = runAsWslExecUserAct(distro, async () => {
        await runWslProcess({
          distro,
          loginPath: 'none',
          script: 'printf ok',
          canStart: () => mayStartWslExec(distro)
        })
        expect(isWslUserActFor(distro)).toBe(false)
        await runWslProcess({
          distro,
          loginPath: 'none',
          script: 'printf second',
          canStart: () => mayStartWslExec(distro)
        })
      })
      expect(await settle(failedAct)).toMatchObject({
        reason: { code: 'WSL_DISTRO_STOPPED', distro }
      })
      expect(wsl.started).toHaveLength(1)
    }
    expect(launched).toEqual([])

    // Timeout and caller-requested AbortSignal cancellation skip launch signal without revoking the act.
    wsl.started = []
    wsl.listed = ['TimeoutAndAbort']
    const controller = new AbortController()
    await settle(
      runAsWslExecUserAct('TimeoutAndAbort', async () => {
        wsl.answer = () => ({ code: null, stdout: '', stderr: '', timedOut: true })
        await runWslProcess({ distro: 'TimeoutAndAbort', loginPath: 'none', script: 'sleep 10' })
        expect(isWslUserActFor('TimeoutAndAbort')).toBe(true)
        wsl.answer = () => {
          controller.abort()
          return { code: null, stdout: '', stderr: '' }
        }
        await runWslProcess({
          distro: 'TimeoutAndAbort',
          loginPath: 'none',
          script: 'sleep 10',
          signal: controller.signal
        })
        expect(isWslUserActFor('TimeoutAndAbort')).toBe(true)
      })
    )

    // Normal tool exit 1 with empty output on a running distro must NOT revoke the act or stall.
    wsl.started = []
    wsl.listed = ['NormalExit1']
    wsl.answer = () => ({ code: 1, stdout: '', stderr: '' })
    const okAct = runAsWslExecUserAct('NormalExit1', async () => {
      const first = await runWslProcess({
        distro: 'NormalExit1',
        loginPath: 'none',
        script: 'test -f /nope',
        canStart: () => mayStartWslExec('NormalExit1')
      })
      expect(first.code).toBe(1)
      expect(isWslUserActFor('NormalExit1')).toBe(true)
      const second = await runWslProcess({
        distro: 'NormalExit1',
        loginPath: 'none',
        script: 'printf still-running',
        canStart: () => mayStartWslExec('NormalExit1')
      })
      return second.code
    })
    expect(await settle(okAct)).toMatchObject({ value: 1 })
    expect(wsl.started).toHaveLength(2)
    expect(launched).toContain('NormalExit1')
  } finally {
    stopLaunch()
  }
})

it('revokes a user act on login-probe host failure or unexpected kill even after prior silent profile exit 1', async () => {
  for (const [distro, killOutcome] of [
    ['ProbeHostFailAfterSilent', { code: 0xffffffff, stdout: '', stderr: 'wsl.exe failed' }],
    ['ProbeNullAfterSilent', { code: null, stdout: '', stderr: '' }]
  ] as const) {
    // Action 1: silent profile exit 1 on a still-running distro sets diedSilentlyAt.
    wsl.started = []
    wsl.listed = [distro]
    wsl.answer = (script) =>
      isPathProbe(script)
        ? killed
        : { code: 0, stdout: '__ORCA_AGENT_PATH__claude\t/usr/bin/claude\n', stderr: '' }
    expect(await settle(detectWslCommandsOnPath({ distro }, ['claude']))).toMatchObject({
      value: new Set(['claude'])
    })

    // Action 2 (after transient cooldown): terminate during the login probe must revoke the fresh act.
    await vi.advanceTimersByTimeAsync(6_000)
    wsl.started = []
    const launched: string[] = []
    const stopLaunch = onWslDistroLaunchSignal((d) => launched.push(d))
    wsl.answer = () => {
      setTimeout(() => (wsl.listed = []), 1_000)
      return killOutcome
    }
    try {
      const result = await settle(
        runAsWslExecUserAct(distro, () => detectWslCommandsOnPath({ distro }, ['claude']))
      )
      expect(result).toMatchObject({ reason: { code: 'WSL_DISTRO_STOPPED', distro } })
      expect(wsl.started.filter((script) => !isPathProbe(script))).toEqual([])
      expect(launched).toEqual([])
    } finally {
      stopLaunch()
    }
  }
})

it('revokes default-distro preflight for both pinned named default and unresolved default without PTY notes', async () => {
  const launched: string[] = []
  const stopLaunch = onWslDistroLaunchSignal((d) => launched.push(d))
  try {
    // Pinned named default distro (`wslDefault: true` resolving to PinnedDefault).
    await vi.advanceTimersByTimeAsync(6_000)
    wsl.lxss = { registrations: [{ id: '{def}', distro: 'PinnedDefault' }], defaultId: '{def}' }
    wsl.listed = ['PinnedDefault']
    wsl.started = []
    wsl.answer = () => {
      setTimeout(() => (wsl.listed = []), 1_000)
      return { code: 0xffffffff, stdout: '', stderr: '' }
    }
    const pinnedStartedAt = performance.now()
    const pinnedResult = await settle(
      runAsWslExecUserAct(undefined, () => detectWslCommandsOnPath({}, ['claude']))
    )
    expect(pinnedResult).toMatchObject({
      reason: { code: 'WSL_DISTRO_STOPPED', distro: 'PinnedDefault' }
    })
    expect(wsl.started.filter((script) => !isPathProbe(script))).toEqual([])
    expect(wasWslDistroWokenSince('PinnedDefault', pinnedStartedAt)).toBe(false)
    expect(launched).toEqual([])

    // Unresolved default sentinel (`resolveWslDefaultDistro` returns UNRESOLVED_WSL_DEFAULT).
    await vi.advanceTimersByTimeAsync(6_000)
    wsl.lxss = null
    wsl.installed = []
    wsl.listed = []
    wsl.started = []
    wsl.answer = () => ({ code: 0xffffffff, stdout: '', stderr: '' })
    const unresolvedStartedAt = performance.now()
    const unresolvedResult = await settle(
      runAsWslExecUserAct(undefined, async () => {
        // Flip default back to a named distro before finally to prove final noteWslDefaultDistroWoken is suppressed.
        const pending = detectWslCommandsOnPath({}, ['claude'])
        wsl.lxss = {
          registrations: [{ id: '{late}', distro: 'LateResolvedDefault' }],
          defaultId: '{late}'
        }
        return pending
      })
    )
    expect(unresolvedResult).toMatchObject({ reason: { code: 'WSL_DISTRO_UNVERIFIABLE' } })
    expect(wsl.started.filter((script) => !isPathProbe(script))).toEqual([])
    expect(wasWslDistroWokenSince('LateResolvedDefault', unresolvedStartedAt)).toBe(false)
    expect(launched).toEqual([])
  } finally {
    stopLaunch()
  }
})

it('enforces exec gate on unguarded runWslProcess steps after a mid-act host failure', async () => {
  const distro = 'UnguardedMultiStep'
  wsl.listed = [distro]
  wsl.started = []
  wsl.answer = () => {
    setTimeout(() => (wsl.listed = []), 1_000)
    return { code: 0xffffffff, stdout: '', stderr: '' }
  }
  const act = runAsWslUserAct(distro, async () => {
    // Optional step 1 fails with host failure; caller catches and runs mandatory step 2 without canStart.
    await runWslProcess({ distro, loginPath: 'none', script: 'printf plugin-metadata' })
    await runWslProcess({ distro, loginPath: 'none', script: 'printf mandatory-scan' })
  })
  expect(await settle(act)).toMatchObject({ reason: { code: 'WSL_DISTRO_STOPPED', distro } })
  expect(wsl.started).toHaveLength(1)
})
