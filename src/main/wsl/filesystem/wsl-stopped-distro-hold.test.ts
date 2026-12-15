import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GateModule from '../discovery/wsl-background-distro-gate'

type State = 'running' | 'stopped' | 'unverifiable'
const reads = vi.hoisted((): { count: number; state: State; pending: Promise<State> | null } => ({
  count: 0,
  state: 'stopped',
  pending: null
}))

// Only the running read is faked: notes, the confirmed-list cache and its listeners are real.
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof GateModule>()),
  readWslDistroRunningState: async () => {
    reads.count += 1
    return reads.pending ?? reads.state
  }
}))

import { blockedWslDistroForPath } from './wsl-path-blocked-distro'
import {
  hasWslStoppedDistroHoldListeners,
  resetWslStoppedDistroHoldsForTests,
  WSL_STOPPED_DISTRO_HOLD_MS
} from './wsl-stopped-distro-hold'
import {
  deferUntilWslDistroRunning,
  noteWslDistroMayHaveStopped,
  WSL_STOP_CONFIRM_MS,
  noteWslDistroWoken
} from '../discovery/wsl-background-distro-gate'
import { resolveRunningWslDistros } from '../discovery/wsl-running-distro-cache'
import { runAsWslUserAct } from '../discovery/wsl-user-act-scope'
import { signalWslDistroLaunched } from '../discovery/wsl-distro-launch-signal'
import { rememberWslHome } from '../discovery/wsl-home-cache'

const platform = process.platform
// The gate's woken, stop-settle and running-list state is module-wide and outlives a test's fake
// clock: each test asks about its own distro, so no test depends on another's clock.
let distroId = 0
let distro = ''
const ask = (name = distro, options: { fresh?: boolean } = {}) =>
  blockedWslDistroForPath('', name, options)
// A UNC touch reaches the hold synchronously; `''` would reach it a microtask later.
const touch = () => blockedWslDistroForPath(`\\\\wsl.localhost\\${distro}\\repo`)

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'win32' })
  reads.count = 0
  reads.state = 'stopped'
  reads.pending = null
  resetWslStoppedDistroHoldsForTests()
  distro = `Distro${++distroId}`
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.useRealTimers()
})

describe('the held "stopped" answer for background WSL readers', () => {
  it('answers a minute of focus-driven asks from one read', async () => {
    for (let i = 0; i < 20; i += 1) {
      expect(await ask()).toEqual({ distro, state: 'stopped' })
      vi.advanceTimersByTime(2_900)
    }
    expect(reads.count).toBe(1)

    vi.advanceTimersByTime(WSL_STOPPED_DISTRO_HOLD_MS)
    await ask()
    expect(reads.count).toBe(2)
  })

  it('reads at least once a minute through 7 minutes of asks, and sees an outside start within one', async () => {
    // QA step 5: a background reader asks every 10 s; the distro starts outside Orca at minute 2.
    const readsPerMinute: number[] = []
    let runningSince: number | null = null
    for (let minute = 0; minute < 7; minute += 1) {
      const before = reads.count
      for (let tick = 0; tick < 6; tick += 1) {
        if (minute === 2 && tick === 0) {
          reads.state = 'running'
        }
        if ((await ask()) === null && runningSince === null) {
          runningSince = minute * 60 + tick * 10
        }
        vi.advanceTimersByTime(10_000)
      }
      readsPerMinute.push(reads.count - before)
    }
    expect(readsPerMinute.every((count) => count >= 1)).toBe(true)
    expect(runningSince).not.toBeNull()
    expect(runningSince! - 120).toBeLessThanOrEqual(WSL_STOPPED_DISTRO_HOLD_MS / 1000)
  })

  it('keys holds case-insensitively', async () => {
    await ask(distro)
    await ask(distro.toUpperCase())
    expect(reads.count).toBe(1)
  })

  it('ends on the woken note, and unsubscribes once no hold remains', async () => {
    await ask()
    expect(hasWslStoppedDistroHoldListeners()).toBe(true)
    noteWslDistroWoken(distro.toLowerCase())
    expect(hasWslStoppedDistroHoldListeners()).toBe(false)
    reads.state = 'running'
    expect(await ask()).toBeNull()
    expect(reads.count).toBe(2)
  })

  it('ends when Orca runs wsl.exe in the distro, including the home probe that remembers a home', async () => {
    await resolveRunningWslDistros(async () => [])
    await ask()
    signalWslDistroLaunched(distro)
    await ask()
    expect(reads.count).toBe(2)
    // Past that launch's boot window a stopped answer holds again, until the home probe's start.
    vi.advanceTimersByTime(31_000)
    await ask()
    await ask()
    expect(reads.count).toBe(3)
    rememberWslHome(distro, `\\\\wsl.localhost\\${distro}\\home\\qa`)
    await ask()
    expect(reads.count).toBe(4)
  })

  it('ends on a settled confirmed list naming the distro, not one probed while it stopped', async () => {
    await ask()
    noteWslDistroMayHaveStopped(distro)
    await resolveRunningWslDistros(async () => [distro])
    await ask()
    expect(reads.count).toBe(1)
    // `wsl --terminate` takes seconds: a list naming it 2 s on may still be the stop in progress.
    vi.advanceTimersByTime(2_000)
    await resolveRunningWslDistros(async () => [distro])
    await ask()
    expect(reads.count).toBe(1)

    vi.advanceTimersByTime(WSL_STOP_CONFIRM_MS)
    await resolveRunningWslDistros(async () => [distro])
    await ask()
    expect(reads.count).toBe(2)
  })

  it('never holds an unverifiable answer', async () => {
    reads.state = 'unverifiable'
    await ask()
    await ask()
    expect(reads.count).toBe(2)
  })

  it('lets fresh callers and user acts past the hold', async () => {
    await ask()
    await ask(distro, { fresh: true })
    expect(reads.count).toBe(2)
    expect(await runAsWslUserAct(distro, () => ask())).toBeNull()
    expect(reads.count).toBe(2)
  })

  it('does not hold a stopped answer from a read the user overtook with a wake', async () => {
    let answer: (state: State) => void = () => {}
    reads.pending = new Promise<State>((resolve) => {
      answer = resolve
    })
    const inFlight = touch()
    // A terminal opens while the focus reader's list is still running.
    noteWslDistroWoken(distro)
    answer('stopped')
    expect(await inFlight).toEqual({ distro, state: 'stopped' })

    reads.pending = null
    reads.state = 'running'
    expect(await touch()).toBeNull()
    expect(reads.count).toBe(2)
  })

  it('ends when a user act on the distro settles, e.g. a 9P touch that booted it', async () => {
    await resolveRunningWslDistros(async () => [])
    await ask()
    await runAsWslUserAct(distro, async () => {})
    await ask()
    expect(reads.count).toBe(2)
  })

  it('keeps the 15 s lease for a probe that beat a boot Orca just started', async () => {
    // A spawn signalled the launch; the next probe runs before the distro finished booting.
    noteWslDistroWoken(distro)
    vi.advanceTimersByTime(1_000)
    await touch()
    await touch()
    expect(reads.count).toBe(2)

    // Two leases on (the answering list may itself be a lease old), a stopped answer holds again.
    vi.advanceTimersByTime(30_000)
    await touch()
    await touch()
    expect(reads.count).toBe(3)
  })

  it('does not hold a list that beat a boot, though it answers a lease past the wake', async () => {
    noteWslDistroWoken(distro)
    vi.advanceTimersByTime(2_000)
    await touch()
    // At 16 s the 2 s list, still inside its lease, answers stopped; the distro has since booted.
    vi.advanceTimersByTime(14_000)
    expect(await touch()).toEqual({ distro, state: 'stopped' })
    reads.state = 'running'
    vi.advanceTimersByTime(1_000)
    expect(await touch()).toBeNull()
  })

  it('does not hold a slow read that a wake overtook early on', async () => {
    let answer: (state: State) => void = () => {}
    reads.pending = new Promise<State>((resolve) => (answer = resolve))
    const slow = touch()
    vi.advanceTimersByTime(1_000)
    noteWslDistroWoken(distro)
    // The read outlasts two leases, so only its start still covers the wake.
    vi.advanceTimersByTime(39_000)
    answer('stopped')
    expect(await slow).toEqual({ distro, state: 'stopped' })
    reads.pending = null
    reads.state = 'running'
    expect(await touch()).toBeNull()
  })

  it('lets work drained by a running list see the distro running, on every stop/start cycle', async () => {
    const seen: Awaited<ReturnType<typeof ask>>[] = []
    for (let cycle = 0; cycle < 2; cycle += 1) {
      reads.state = 'stopped'
      await resolveRunningWslDistros(async () => [])
      vi.advanceTimersByTime(1_000)
      await ask()
      // As the file-watcher retry does: a UNC touch from the drained task.
      deferUntilWslDistroRunning(distro, `cycle-${cycle}`, async () => {
        seen.push(await touch())
      })
      reads.state = 'running'
      vi.advanceTimersByTime(1_000)
      await resolveRunningWslDistros(async () => [distro])
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(seen).toEqual([null, null])
  })
})
