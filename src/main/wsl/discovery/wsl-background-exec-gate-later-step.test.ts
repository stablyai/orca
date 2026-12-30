import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroCatalog from './distro-catalog'
import {
  blockedWslDistroForExec,
  mayStartWslExec,
  runAsWslExecUserAct
} from './wsl-background-exec-gate'
import { noteWslDistroMayHaveStopped, wasWslDistroWokenSince } from './wsl-background-distro-gate'
import { onWslDistroLaunchSignal } from './wsl-distro-launch-signal'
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  wsl.lists = 0
  resetWslStoppedDistroHoldsForTests()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  resetWslStoppedDistroHoldsForTests()
  vi.useRealTimers()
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
      // Nested act on the same distro inherits the outer start and stays revoked.
      await runAsWslUserAct(distro, async () => {
        expect(isWslUserActFor(distro)).toBe(false)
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
    expect(launched).toEqual([])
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
