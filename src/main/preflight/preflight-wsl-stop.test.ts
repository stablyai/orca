import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'
import { runAsWslExecUserAct } from '../wsl/discovery/wsl-background-exec-gate'
import { resolveRunningWslDistros } from '../wsl/discovery/wsl-running-distro-cache'
import { _resetPreflightCache, runPreflightCheck } from './agent-detection'
import { detectWslCommandsOnPath } from './preflight-wsl-agent-detection'
import { probeWslAgentExecutableIdentity } from './wsl-agent-executable-identity'

type Run = { code: number; stdout: string; stderr: string }
const wsl = vi.hoisted(() => {
  const state: {
    listed: string[]
    started: string[]
    answer: (script: string) => Run
  } = { listed: [], started: [], answer: () => ({ code: 0, stdout: '', stderr: '' }) }
  return state
})

// Only wsl.exe is faked: the runner, the PATH probe, the running-list cache and the gate are real.
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async (spec: { args?: readonly string[] }) => {
    const script = (spec.args ?? []).join(' ')
    wsl.started.push(script)
    // ast-grep-ignore: test-no-real-time-wait -- fake clock; a run must take time, or a list from before it counts as fresh
    await new Promise((resolve) => setTimeout(resolve, 50))
    return { signal: null, timedOut: false, ...wsl.answer(script) }
  }
}))
vi.mock('../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) => resolveRunningWslDistros(async () => [...wsl.listed], options)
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

it('starts no Step identity verification when the distro stops before each attempt', async () => {
  const distro = 'StepStop'
  wsl.listed = [distro]
  wsl.answer = (script) => {
    if (isPathProbe(script)) {
      wsl.listed = []
      return answerPathProbe(script)
    }
    return { code: 0, stdout: '', stderr: '' }
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await settle(probeWslAgentExecutableIdentity('step', { distro }, 'step', []))
    expect(result).toMatchObject({ reason: { code: 'WSL_DISTRO_STOPPED' } })
  }
  expect(wsl.started.filter((script) => !isPathProbe(script))).toEqual([])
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
