import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteRuntimePtySlowProbeRecoveryState } from './remote-runtime-pty-slow-probe-recovery-state'
import {
  REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS,
  REMOTE_RUNTIME_SLOW_PROBE_BUDGET_MS,
  REMOTE_RUNTIME_SLOW_RETRY_DRAIN_MS,
  REMOTE_RUNTIME_SLOW_RETRY_GIVE_UP_MS
} from './remote-runtime-pty-recovery-limits'

type Pane = { state: RemoteRuntimePtySlowProbeRecoveryState; probes: number[] }

const panes: Pane[] = []
let probeable = true
let paneFilter: (pane: Pane) => boolean = () => true
let onProbe: (pane: Pane, epoch: number) => void = () => {}

function recoveringPane(hostId = 'env-1'): Pane {
  const pane: Pane = {
    probes: [],
    state: new RemoteRuntimePtySlowProbeRecoveryState(undefined, {
      hostId,
      canProbe: () => probeable && paneFilter(pane),
      replay: (epoch) => {
        pane.probes.push(epoch)
        onProbe(pane, epoch)
      }
    })
  }
  pane.state.begin()
  panes.push(pane)
  return pane
}

async function latchedPanes(count: number, hostId = 'env-1'): Promise<Pane[]> {
  const created = Array.from({ length: count }, () => recoveringPane(hostId))
  await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS)
  expect(created.every((pane) => pane.state.currentPhase === 'disconnected')).toBe(true)
  return created
}

const probeCount = (group: Pane[]): number =>
  group.reduce((total, pane) => total + pane.probes.length, 0)

describe('remote terminal slow retry after the recovery cutoff', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    probeable = true
    paneFilter = () => true
    onProbe = () => {}
  })
  afterEach(() => {
    for (const pane of panes.splice(0)) {
      pane.state.dispose()
    }
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('makes one attempt per host per tick on a capped cadence, however many panes are latched', async () => {
    const otherHost = recoveringPane('env-2')
    const host = await latchedPanes(25)
    // One timer per host, none per pane.
    expect(vi.getTimerCount()).toBe(2)

    const attemptsAt: number[] = []
    for (const elapsedMs of [60_000, 120_000, 300_000, 300_000, 300_000]) {
      await vi.advanceTimersByTimeAsync(elapsedMs - 1)
      const before = probeCount(host)
      await vi.advanceTimersByTimeAsync(1)
      attemptsAt.push(probeCount(host) - before)
    }
    expect(attemptsAt).toEqual([1, 1, 1, 1, 1])
    expect(probeCount(host)).toBe(5)
    // Each tick probes a different pane, so one broken pane cannot hide a reachable host.
    expect(host.filter((pane) => pane.probes.length === 1)).toHaveLength(5)
    expect(host.every((pane) => pane.state.hasSlowRetry)).toBe(true)
    expect(otherHost.probes.length).toBeGreaterThan(0)
  })

  it('re-latches a failed probe at once instead of running the fast ladder again', async () => {
    const [pane] = await latchedPanes(1)
    const fastRetry = vi.fn()
    onProbe = ({ state }, epoch) => state.schedule(epoch, fastRetry)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(pane.probes).toHaveLength(1)
    expect(pane.state.currentPhase).toBe('disconnected')
    await vi.advanceTimersByTimeAsync(119_000)
    expect(fastRetry).not.toHaveBeenCalled()
    expect(pane.probes).toHaveLength(1)

    // A probe that never answers is bounded too.
    onProbe = () => {}
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pane.state.isProbingAfterDeadline).toBe(true)
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_SLOW_PROBE_BUDGET_MS)
    expect(pane.state.currentPhase).toBe('disconnected')
  })

  it('keeps the slowed cadence when a pane re-latches without an attach', async () => {
    const [pane] = await latchedPanes(1)
    await vi.advanceTimersByTimeAsync(60_000 + REMOTE_RUNTIME_SLOW_PROBE_BUDGET_MS)
    await vi.advanceTimersByTimeAsync(120_000 + REMOTE_RUNTIME_SLOW_PROBE_BUDGET_MS)
    expect(pane.probes).toHaveLength(2)

    // A handle republish opens a window with begin(); it is not evidence the host is back.
    pane.state.begin()
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS)
    expect(pane.state.currentPhase).toBe('disconnected')
    await vi.advanceTimersByTimeAsync(299_000)
    expect(pane.probes).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pane.probes).toHaveLength(3)
  })

  it('follows a proven host one pane a second and stops at the first pane that does not attach', async () => {
    const page = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
    vi.stubGlobal('document', page)
    const host = await latchedPanes(6)
    const answering = new Set(host.slice(0, 3))
    onProbe = (pane) => {
      if (answering.has(pane)) {
        pane.state.markHealthy()
      }
    }
    await vi.advanceTimersByTimeAsync(60_000)
    // One attach is not a burst of five.
    expect(probeCount(host)).toBe(1)
    await vi.advanceTimersByTimeAsync(2 * REMOTE_RUNTIME_SLOW_RETRY_DRAIN_MS)
    expect(host.slice(0, 3).every((pane) => pane.state.currentPhase === 'idle')).toBe(true)

    // The fourth pane fails, so the rest wait for the slow cadence again.
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_SLOW_RETRY_DRAIN_MS)
    expect(probeCount(host)).toBe(4)
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_SLOW_PROBE_BUDGET_MS + 20_000)
    expect(probeCount(host)).toBe(4)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(probeCount(host)).toBe(5)

    // A drain does not continue past a pane that closes mid-attempt.
    answering.add(host[4])
    onProbe = (pane) => {
      if (pane === host[4]) {
        pane.state.dispose()
      }
    }
    host[3].state.markHealthy()
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_SLOW_RETRY_DRAIN_MS)
    expect(host[4].probes).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(10 * REMOTE_RUNTIME_SLOW_RETRY_DRAIN_MS)
    expect(host[5].probes).toHaveLength(0)
  })

  it('does not grow what an online or resume event fires as probes fail', async () => {
    const { retryAllRemoteRuntimePtyRecoveriesNow } =
      await import('./remote-runtime-pty-recovery-state')
    const host = await latchedPanes(5)
    onProbe = ({ state }, epoch) => state.schedule(epoch, () => {})
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(probeCount(host)).toBeGreaterThanOrEqual(4)
    expect(retryAllRemoteRuntimePtyRecoveriesNow()).toBe(0)
  })

  it('gives each pane of an answering host one quick attempt, then stays quiet', async () => {
    const host = await latchedPanes(25)
    const answered = new Set<Pane>()
    probeable = true
    onProbe = (pane, epoch) => {
      // The host answers but the pane cannot attach, as with a broken handle.
      answered.add(pane)
      pane.state.hostAnswered()
      pane.state.schedule(epoch, () => {})
    }
    const canProbe = (pane: Pane): boolean => !answered.has(pane)
    paneFilter = canProbe
    await vi.advanceTimersByTimeAsync(60_000 + 30 * REMOTE_RUNTIME_SLOW_RETRY_DRAIN_MS)
    expect(host.map((pane) => pane.probes.length)).toEqual(host.map(() => 1))
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000)
    expect(probeCount(host)).toBe(25)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops every pane of a host once the host refuses one probe', async () => {
    const host = await latchedPanes(25)
    onProbe = (pane) => pane.state.endHostSlowRetry()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(probeCount(host)).toBe(1)
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000)
    expect(probeCount(host)).toBe(1)
    expect(host.some((pane) => pane.state.hasSlowRetry)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('makes no attempt in a hidden window, for a pane no retry can fix, or after the give-up bound', async () => {
    let visibilityListener = (): void => {}
    const page = {
      visibilityState: 'hidden',
      addEventListener: (_type: string, listener: () => void) => {
        visibilityListener = listener
      },
      removeEventListener: () => {}
    }
    vi.stubGlobal('document', page)
    const [hidden] = await latchedPanes(1)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(hidden.probes).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    page.visibilityState = 'visible'
    visibilityListener()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(hidden.probes).toHaveLength(1)
    // Hiding the window ends the attempt in flight instead of letting it keep polling.
    expect(hidden.state.isProbingAfterDeadline).toBe(true)
    page.visibilityState = 'hidden'
    visibilityListener()
    expect(hidden.state.isProbingAfterDeadline).toBe(false)
    expect(hidden.state.currentPhase).toBe('disconnected')
    page.visibilityState = 'visible'
    hidden.state.dispose()

    probeable = false
    const [refused] = await latchedPanes(1, 'env-refused')
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(refused.probes).toHaveLength(0)
    expect(refused.state.hasSlowRetry).toBe(false)

    probeable = true
    const [abandoned] = await latchedPanes(1, 'env-abandoned')
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_SLOW_RETRY_GIVE_UP_MS + 10 * 60_000)
    const attempts = abandoned.probes.length
    expect(attempts).toBeGreaterThan(0)
    expect(abandoned.state.hasSlowRetry).toBe(false)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(abandoned.probes).toHaveLength(attempts)
    expect(vi.getTimerCount()).toBe(0)

    // A Reconnect that attaches ends the outage, so the next one gets a fresh budget.
    abandoned.state.begin()
    abandoned.state.markHealthy()
    abandoned.state.begin()
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS)
    expect(abandoned.state.hasSlowRetry).toBe(true)
  })
})
