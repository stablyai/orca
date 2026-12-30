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

const wsl = vi.hoisted((): { listed: string[]; lists: number } => ({ listed: [], lists: 0 }))
// Only wsl.exe is faked: the running-list cache and the gate are real.
vi.mock('./distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) =>
    resolveRunningWslDistros(async () => {
      wsl.lists += 1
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

it('revokes an active user act on mid-act unasked stop, throws stopped, and suppresses wake/launch', async () => {
  const distro = 'MidActRevoke'
  wsl.listed = [distro]
  const launched: string[] = []
  const stopLaunch = onWslDistroLaunchSignal((d) => launched.push(d))
  const startedAt = performance.now()
  try {
    const act = runAsWslExecUserAct(distro, async () => {
      expect(isWslUserActFor(distro)).toBe(true)
      vi.advanceTimersByTime(100)
      noteWslDistroMayHaveStopped(distro)
      expect(isWslUserActFor(distro)).toBe(false)
      // Nested act on the same distro (including across A -> B -> A) stays revoked without authorizing A inside B.
      await runAsWslUserAct('OtherDistro', async () => {
        expect(isWslUserActFor(distro)).toBe(false)
        vi.advanceTimersByTime(10)
        await runAsWslUserAct(distro, async () => {
          expect(isWslUserActFor(distro)).toBe(false)
        })
      })
      wsl.listed = []
      await mayStartWslExec(distro)
    })
    const [settled] = await Promise.all([
      Promise.allSettled([act]).then(([r]) => r),
      vi.advanceTimersByTimeAsync(6_000)
    ])
    expect(settled).toMatchObject({ reason: { code: 'WSL_DISTRO_STOPPED', distro } })
    expect(wasWslDistroWokenSince(distro, startedAt)).toBe(false)
    expect(launched).not.toContain(distro)
  } finally {
    stopLaunch()
  }
})

it('keeps user act active across slow cold-start seen list omissions and clean shell exits', async () => {
  const coldDistro = 'SlowColdStart'
  noteWslDistroMayHaveStopped(coldDistro)
  await vi.advanceTimersByTimeAsync(100)
  wsl.listed = []
  wsl.lists = 0

  await runAsWslExecUserAct(coldDistro, async () => {
    expect(isWslUserActFor(coldDistro)).toBe(true)
    // Concurrent stale running-list omission during cold boot stamps seen: true.
    noteWslDistroMayHaveStopped(coldDistro, { seen: true })
    expect(isWslUserActFor(coldDistro)).toBe(true)
    expect(await mayStartWslExec(coldDistro)).toBe(true)
    // Clean guest shell exit during an active act does not revoke it either.
    noteWslDistroMayHaveStopped(coldDistro, { shellExit: true })
    expect(isWslUserActFor(coldDistro)).toBe(true)
    expect(await mayStartWslExec(coldDistro)).toBe(true)
  })
  expect(wsl.lists).toBe(0)
})

it('keeps a stopped-distro hold when noteWslDistroWokenForPath sees a mid-act stop', async () => {
  const distro = 'HoldAfterStop'
  wsl.listed = []
  const actStartedAt = performance.now()
  await vi.advanceTimersByTimeAsync(50)
  noteWslDistroMayHaveStopped(distro)
  holdWslDistroStopped(distro)

  noteWslDistroWokenForPath(`\\\\wsl.localhost\\${distro}\\repo`, null, actStartedAt)
  expect(isWslDistroStoppedHeld(distro)).toBe(true)
  await vi.advanceTimersByTimeAsync(6_000)
  expect(isWslDistroStoppedHeld(distro)).toBe(true)
})

it('revokes an active user act on confirmed running-to-stopped disappearance while keeping confirm floor exact', async () => {
  const distro = 'DisappearedRunning'
  wsl.listed = [distro]
  expect(await readConfirmedRunningWslDistros({ startedAfter: performance.now() })).toEqual({
    status: 'confirmed',
    distros: [distro]
  })
  const launched: string[] = []
  const stopLaunch = onWslDistroLaunchSignal((d) => launched.push(d))
  try {
    const act = runAsWslExecUserAct(distro, async () => {
      expect(isWslUserActFor(distro)).toBe(true)
      vi.advanceTimersByTime(100)
      // Concurrent running-list probe observes the previously running distro disappear.
      wsl.listed = []
      await readConfirmedRunningWslDistros({ startedAfter: performance.now() })
      expect(isWslUserActFor(distro)).toBe(false)
      // Disappearance already saw the stop finish, so wslStopConfirmFloor stays -Infinity.
      expect(wslStopConfirmFloor(distro)).toBe(-Infinity)
      await mayStartWslExec(distro)
    })
    const [settled] = await Promise.all([
      Promise.allSettled([act]).then(([r]) => r),
      vi.advanceTimersByTimeAsync(2_000)
    ])
    expect(settled).toMatchObject({ reason: { code: 'WSL_DISTRO_STOPPED', distro } })
    expect(launched).toEqual([])
  } finally {
    stopLaunch()
  }
})
