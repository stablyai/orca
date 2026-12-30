import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroCatalog from './distro-catalog'
import {
  blockedWslDistroForExec,
  mayStartWslExec,
  runAsWslExecUserAct
} from './wsl-background-exec-gate'
import {
  noteWslDistroMayHaveStopped,
  readConfirmedRunningWslDistros,
  wasWslDistroWokenSince
} from './wsl-background-distro-gate'
import { onWslDistroLaunchSignal } from './wsl-distro-launch-signal'
import { wslStopConfirmFloor } from './wsl-distro-stop-window'
import { resolveRunningWslDistros } from './wsl-running-distro-cache'
import { isWslUserActFor, runAsWslUserAct } from './wsl-user-act-scope'
import {
  holdWslDistroStopped,
  isWslDistroStoppedHeld,
  resetWslStoppedDistroHoldsForTests
} from '../filesystem/wsl-stopped-distro-hold'
import { noteWslDistroWokenForPath } from '../filesystem/wsl-unc-access-gate'

const wsl = vi.hoisted((): { listed: string[]; lists: number; listDelayMs: number } => ({
  listed: [],
  lists: 0,
  listDelayMs: 0
}))
// Only wsl.exe is faked: the running-list cache and the gate are real.
vi.mock('./distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) =>
    resolveRunningWslDistros(async () => {
      wsl.lists += 1
      if (wsl.listDelayMs > 0) {
        // ast-grep-ignore: test-no-real-time-wait -- fake clock; delayed pre-click list resolution
        await new Promise((resolve) => setTimeout(resolve, wsl.listDelayMs))
      }
      return [...wsl.listed]
    }, options)
}))

const platform = process.platform

// One monotonic fake clock across tests: the running-list cache outlives each test.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
})

afterAll(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  wsl.lists = 0
  wsl.listDelayMs = 0
  resetWslStoppedDistroHoldsForTests()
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

const readNow = () => readConfirmedRunningWslDistros({ startedAfter: performance.now() })
const settleAct = <T>(work: Promise<T>, ms = 6_000) =>
  Promise.all([Promise.allSettled([work]).then(([r]) => r), vi.advanceTimersByTimeAsync(ms)]).then(
    ([r]) => r
  )

it('revokes an active user act on mid-act unasked stop, keeps cold-start/shellExit active, and preserves stopped holds', async () => {
  const d = 'MidActRevoke'
  wsl.listed = [d]
  const launched: string[] = []
  const stop = onWslDistroLaunchSignal((x) => launched.push(x))
  const t0 = performance.now()
  try {
    const act = runAsWslExecUserAct(d, async () => {
      expect(isWslUserActFor(d)).toBe(true)
      vi.advanceTimersByTime(100)
      noteWslDistroMayHaveStopped(d)
      expect(isWslUserActFor(d)).toBe(false)
      await runAsWslUserAct('OtherDistro', async () => {
        expect(isWslUserActFor(d)).toBe(false)
        vi.advanceTimersByTime(10)
        await runAsWslUserAct(d, async () => expect(isWslUserActFor(d)).toBe(false))
      })
      wsl.listed = []
      await mayStartWslExec(d)
    })
    expect(await settleAct(act)).toMatchObject({
      reason: { code: 'WSL_DISTRO_STOPPED', distro: d }
    })
    expect(wasWslDistroWokenSince(d, t0)).toBe(false)
    expect(launched).not.toContain(d)
  } finally {
    stop()
  }

  const cold = 'SlowColdStart'
  noteWslDistroMayHaveStopped(cold)
  await vi.advanceTimersByTimeAsync(100)
  Object.assign(wsl, { listed: [], lists: 0 })
  await runAsWslExecUserAct(cold, async () => {
    for (const opts of [{ seen: true }, { shellExit: true }] as const) {
      noteWslDistroMayHaveStopped(cold, opts)
      expect(isWslUserActFor(cold)).toBe(true)
      expect(await mayStartWslExec(cold)).toBe(true)
    }
  })
  expect(wsl.lists).toBe(0)

  const held = 'HoldAfterStop'
  const holdStart = performance.now()
  await vi.advanceTimersByTimeAsync(50)
  noteWslDistroMayHaveStopped(held)
  holdWslDistroStopped(held)
  noteWslDistroWokenForPath(`\\\\wsl.localhost\\${held}\\repo`, null, holdStart)
  expect(isWslDistroStoppedHeld(held)).toBe(true)
  await vi.advanceTimersByTimeAsync(6_000)
  expect(isWslDistroStoppedHeld(held)).toBe(true)
})

it('distinguishes pre-click delayed list disappearance from genuine post-start mid-act disappearance', async () => {
  const d = 'DisappearedRunning'
  wsl.listed = [d]
  await readNow()
  Object.assign(wsl, { listed: [], listDelayMs: 200 })
  const preClick = readNow()
  await vi.advanceTimersByTimeAsync(50)
  await runAsWslExecUserAct(d, async () => {
    await vi.advanceTimersByTimeAsync(200)
    await preClick
    expect(isWslUserActFor(d)).toBe(true)
    expect(await mayStartWslExec(d)).toBe(true)
  })
  Object.assign(wsl, { listDelayMs: 0, listed: [d] })
  await readNow()
  const launched: string[] = []
  const stop = onWslDistroLaunchSignal((x) => launched.push(x))
  try {
    const act = runAsWslExecUserAct(d, async () => {
      vi.advanceTimersByTime(100)
      wsl.listed = []
      await readNow()
      expect(isWslUserActFor(d)).toBe(false)
      expect(wslStopConfirmFloor(d)).toBe(-Infinity)
      await mayStartWslExec(d)
    })
    expect(await settleAct(act, 2_000)).toMatchObject({
      reason: { code: 'WSL_DISTRO_STOPPED', distro: d }
    })
    expect(launched).toEqual([])
  } finally {
    stop()
  }
})
