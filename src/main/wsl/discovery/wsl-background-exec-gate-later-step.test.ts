import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroCatalog from './distro-catalog'
import { blockedWslDistroForExec } from './wsl-background-exec-gate'
import * as execGate from './wsl-background-exec-gate'
import * as distroGate from './wsl-background-distro-gate'
import { onWslDistroLaunchSignal } from './wsl-distro-launch-signal'
import { wslStopConfirmFloor } from './wsl-distro-stop-window'
import { resolveRunningWslDistros } from './wsl-running-distro-cache'
import { isWslUserActFor, runAsWslUserAct } from './wsl-user-act-scope'
import { runWslListProbe, setWslListRunner } from '../execution/wsl-exe-process'
import {
  holdWslDistroStopped,
  isWslDistroStoppedHeld,
  resetWslStoppedDistroHoldsForTests
} from '../filesystem/wsl-stopped-distro-hold'
import { noteWslDistroWokenForPath } from '../filesystem/wsl-unc-access-gate'

const wsl = vi.hoisted(() => ({ listed: Array<string>(), lists: 0, delay: 0, inc: false, late: 0 }))
const fakeDelay = (ms: number) =>
  // ast-grep-ignore: test-no-real-time-wait -- fake clock; delayed pre-click list resolution
  new Promise((r) => setTimeout(r, ms))
// Only wsl.exe is faked: the running-list cache and the gate are real.
vi.mock('./distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) =>
    resolveRunningWslDistros(async (noteStart) => {
      wsl.lists += 1
      if (wsl.late > 0) {
        const spec = { program: 'wsl.exe', args: ['--list'], timeoutMs: 5e3 }
        return (await runWslListProbe(spec, 10_000, noteStart)).stdout.split('\n').filter(Boolean)
      }
      await (wsl.delay > 0 ? fakeDelay(wsl.delay) : undefined)
      if (wsl.inc) {
        wsl.inc = false
        throw Object.assign(new Error('inc'), { code: 'ERR_ORCA_CHILD_STDOUT_DRAIN_INCOMPLETE' })
      }
      return [...wsl.listed]
    }, options)
}))

const platform = process.platform
beforeAll(() => vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] }))
afterAll(() => vi.useRealTimers())

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  Object.assign(wsl, { lists: 0, delay: 0, inc: false, late: 0 })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  resetWslStoppedDistroHoldsForTests()
})

it('refuses a later background step in a distro that stopped unnoticed since the first', async () => {
  wsl.listed = ['Ubuntu']
  expect(await blockedWslDistroForExec('Ubuntu')).toBeNull()

  wsl.listed = []
  await vi.advanceTimersByTimeAsync(1_000)
  const later = blockedWslDistroForExec('Ubuntu', { fresh: true })
  await vi.advanceTimersByTimeAsync(5_000)

  expect(await later).toEqual({ distro: 'Ubuntu', state: 'stopped' })
})

const readNow = () => distroGate.readConfirmedRunningWslDistros({ startedAfter: performance.now() })
const adv = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const expectRevokedAct = async (d: string, body: () => Promise<void>) => {
  const launched: string[] = []
  const stop = onWslDistroLaunchSignal((x) => launched.push(x))
  const act = execGate.runAsWslExecUserAct(d, body)
  const [res] = await Promise.all([Promise.allSettled([act]), adv(6_000)]).finally(stop)
  expect(res[0]).toMatchObject({ reason: { code: 'WSL_DISTRO_STOPPED', distro: d } })
  expect(launched.filter((x) => x !== 'OtherDistro')).toEqual([])
}

it('revokes an active user act on mid-act unasked stop, keeps cold-start/shellExit active, and preserves stopped holds', async () => {
  const [d, cold, held] = ['MidActRevoke', 'SlowColdStart', 'HoldAfterStop']
  const t0 = performance.now()
  wsl.listed = [d]
  await expectRevokedAct(d, async () => {
    expect(isWslUserActFor(d)).toBe(true)
    vi.advanceTimersByTime(100)
    distroGate.noteWslDistroMayHaveStopped(d)
    expect(isWslUserActFor(d)).toBe(false)
    await runAsWslUserAct('OtherDistro', async () => {
      expect(isWslUserActFor(d)).toBe(false)
      vi.advanceTimersByTime(10)
      await runAsWslUserAct(d, async () => expect(isWslUserActFor(d)).toBe(false))
    })
    wsl.listed = []
    await execGate.mayStartWslExec(d)
  })
  expect(distroGate.wasWslDistroWokenSince(d, t0)).toBe(false)
  distroGate.noteWslDistroMayHaveStopped(cold)
  await adv(100)
  Object.assign(wsl, { listed: [], lists: 0 })
  await execGate.runAsWslExecUserAct(cold, async () => {
    for (const opts of [{ seen: true }, { shellExit: true }] as const) {
      distroGate.noteWslDistroMayHaveStopped(cold, opts)
      expect([isWslUserActFor(cold), await execGate.mayStartWslExec(cold)]).toEqual([true, true])
    }
  })
  expect(wsl.lists).toBe(0)
  const holdStart = performance.now()
  await adv(50)
  distroGate.noteWslDistroMayHaveStopped(held)
  holdWslDistroStopped(held)
  noteWslDistroWokenForPath(`\\\\wsl.localhost\\${held}\\repo`, null, holdStart)
  expect(isWslDistroStoppedHeld(held)).toBe(true)
  await adv(6_000)
  expect(isWslDistroStoppedHeld(held)).toBe(true)
})

it('distinguishes pre-click delayed list disappearance from post-start and post-click retry disappearances', async () => {
  const d = 'DisappearedRunning'
  const seed = async (next: object) => {
    Object.assign(wsl, { delay: 0, inc: false, late: 0, listed: [d] })
    await readNow()
    Object.assign(wsl, { listed: [], ...next })
  }
  await seed({ delay: 200 })
  const preClick = readNow()
  await adv(50)
  await execGate.runAsWslExecUserAct(d, async () => {
    await adv(200)
    await preClick
    expect([isWslUserActFor(d), await execGate.mayStartWslExec(d)]).toEqual([true, true])
  })
  await seed({})
  await expectRevokedAct(d, async () => {
    vi.advanceTimersByTime(100)
    await readNow()
    expect([isWslUserActFor(d), wslStopConfirmFloor(d)]).toEqual([false, -Infinity])
    await execGate.mayStartWslExec(d)
  })
  setWslListRunner(async () => {
    const [delay, stdout] = [wsl.late, wsl.late ? `${d}\n` : wsl.listed.join('\n')]
    wsl.late = 0
    await fakeDelay(delay || 10)
    return { code: 0, signal: null, stdout, stderr: '', timedOut: false, sinceStartMs: delay || 10 }
  })
  for (const cfg of [{ delay: 200, inc: true }, { late: 1_200 }]) {
    await seed(cfg)
    const preRetry = readNow()
    await adv(50)
    await expectRevokedAct(d, async () => {
      await preRetry
      expect(isWslUserActFor(d)).toBe(false)
      await execGate.mayStartWslExec(d)
    })
  }
})
