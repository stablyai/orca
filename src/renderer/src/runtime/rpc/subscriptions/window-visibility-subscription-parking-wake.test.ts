// A hidden window's parked stream for one host resumes for that host's agent-attention notice, as
// background traffic, and parks again; no other host's stream opens or closes (#70636).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  installWindowVisibilitySubscriptionParking,
  type WindowVisibilitySubscriptionSpec
} from './window-visibility-subscription-parking'

const visibility = vi.hoisted(() => ({
  visible: true,
  listeners: new Set<() => void>()
}))
vi.mock('@/lib/window-activity/window-park-visibility', () => ({
  WINDOW_HIDE_PARK_GRACE_MS: 500,
  getWindowParkVisible: () => visibility.visible,
  subscribeWindowParkVisibility: (onChange: () => void) => {
    visibility.listeners.add(onChange)
    return () => visibility.listeners.delete(onChange)
  }
}))

function setVisible(visible: boolean): void {
  visibility.visible = visible
  for (const listener of visibility.listeners) {
    listener()
  }
}

function liveSpec() {
  const unsubscribe = vi.fn()
  const starts: { visibilityGeneration: number; background: boolean | undefined }[] = []
  const spec: WindowVisibilitySubscriptionSpec = {
    subscribe: vi.fn(async (_isCurrent, { visibilityGeneration, background }) => {
      starts.push({ visibilityGeneration, background })
      return { unsubscribe }
    })
  }
  return { spec, unsubscribe, starts }
}

describe('window visibility subscription parking wake', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    visibility.visible = true
    visibility.listeners.clear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("resumes only the woken host's stream, in the background, and parks it after the hold", async () => {
    const hostA = liveSpec()
    const hostB = liveSpec()
    const onVisibilityResume = vi.fn()
    const parking = installWindowVisibilitySubscriptionParking([hostA.spec, hostB.spec], {
      onVisibilityResume
    })
    await vi.advanceTimersByTimeAsync(0)
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(hostA.unsubscribe).toHaveBeenCalledTimes(1)
    expect(hostB.unsubscribe).toHaveBeenCalledTimes(1)

    parking.wakeWhileHidden([0], 10_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(hostA.spec.subscribe).toHaveBeenCalledTimes(2)
    expect(hostA.starts[1]).toEqual({
      visibilityGeneration: expect.any(Number),
      background: true
    })
    expect(hostA.starts[1]!.visibilityGeneration).toBeGreaterThan(0)
    expect(onVisibilityResume).toHaveBeenCalledWith({
      visibilityGeneration: hostA.starts[1]!.visibilityGeneration,
      restartingSpecIndexes: [0]
    })

    await vi.advanceTimersByTimeAsync(9_999)
    expect(hostA.unsubscribe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(hostA.unsubscribe).toHaveBeenCalledTimes(2)
    // Host B never opened or closed for host A's wake.
    expect(hostB.spec.subscribe).toHaveBeenCalledTimes(1)
    expect(hostB.unsubscribe).toHaveBeenCalledTimes(1)

    // A reveal restarts both as the user's streams, under a newer generation than the wake's.
    setVisible(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(hostA.starts[2]).toEqual({
      visibilityGeneration: expect.any(Number),
      background: false
    })
    expect(hostB.starts[1]!.background).toBe(false)
    parking()
  })

  it('extends one hold for repeated notices instead of restarting the stream', async () => {
    const { spec, unsubscribe } = liveSpec()
    const parking = installWindowVisibilitySubscriptionParking([spec])
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)

    parking.wakeWhileHidden([0], 10_000)
    await vi.advanceTimersByTimeAsync(6_000)
    parking.wakeWhileHidden([0], 10_000)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(spec.subscribe).toHaveBeenCalledTimes(2)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(unsubscribe).toHaveBeenCalledTimes(2)
    parking()
  })

  it('does nothing for a shown window, whose streams are already live', async () => {
    const { spec, unsubscribe } = liveSpec()
    const parking = installWindowVisibilitySubscriptionParking([spec])
    await vi.advanceTimersByTimeAsync(0)
    parking.wakeWhileHidden([0], 10_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(spec.subscribe).toHaveBeenCalledTimes(1)

    // Hiding right after still parks on the normal grace; no hold was left behind.
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    parking()
  })

  it('keeps a held stream through a park that lands during its hold', async () => {
    const hostA = liveSpec()
    const hostB = liveSpec()
    const parking = installWindowVisibilitySubscriptionParking([hostA.spec, hostB.spec])
    await vi.advanceTimersByTimeAsync(0)
    setVisible(false)
    // Inside the hide grace both streams are still live; the wake holds A alone.
    parking.wakeWhileHidden([0], 10_000)
    await vi.advanceTimersByTimeAsync(500)
    expect(hostA.unsubscribe).not.toHaveBeenCalled()
    expect(hostB.unsubscribe).toHaveBeenCalledTimes(1)
    expect(hostA.spec.subscribe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(9_500)
    expect(hostA.unsubscribe).toHaveBeenCalledTimes(1)
    parking()
  })

  it('leaves a held stream live when the window comes back during the hold', async () => {
    const { spec, unsubscribe } = liveSpec()
    const parking = installWindowVisibilitySubscriptionParking([spec])
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    parking.wakeWhileHidden([0], 10_000)
    await vi.advanceTimersByTimeAsync(0)
    setVisible(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(spec.subscribe).toHaveBeenCalledTimes(2)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    parking()
  })

  it("leaves the user's park delay alone when the window comes back soon after a hold", async () => {
    const { spec, unsubscribe } = liveSpec()
    const parking = installWindowVisibilitySubscriptionParking([spec])
    setVisible(false)
    await vi.advanceTimersByTimeAsync(5_000)
    parking.wakeWhileHidden([0], 10_000)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(unsubscribe).toHaveBeenCalledTimes(2)
    // Back 1 s after the hold parked the stream; the user was away 16 s, so no backoff.
    await vi.advanceTimersByTimeAsync(1_000)
    setVisible(true)
    await vi.advanceTimersByTimeAsync(0)
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(unsubscribe).toHaveBeenCalledTimes(3)
    parking()
  })

  it("treats a woken stream as the user's once the window is shown", async () => {
    const ends: (() => void)[] = []
    const starts: (boolean | undefined)[] = []
    const spec: WindowVisibilitySubscriptionSpec = {
      subscribe: vi.fn(async (_isCurrent, { background, ended }) => {
        starts.push(background)
        ends.push(ended)
        return { unsubscribe: () => {} }
      })
    }
    const parking = installWindowVisibilitySubscriptionParking([spec])
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    parking.wakeWhileHidden([0], 10_000)
    await vi.advanceTimersByTimeAsync(0)
    setVisible(true)
    await vi.advanceTimersByTimeAsync(0)
    // The woken stream ends while shown; its resubscribe is an ordinary one.
    ends.at(-1)!()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(starts).toEqual([false, true, false])
    parking()
  })

  it('cancels a pending hold on dispose', async () => {
    const { spec, unsubscribe } = liveSpec()
    const parking = installWindowVisibilitySubscriptionParking([spec])
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    parking.wakeWhileHidden([0], 10_000)
    await vi.advanceTimersByTimeAsync(0)
    parking()
    expect(unsubscribe).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts a held host that a reveal still had queued, now and as a wake', async () => {
    // Every other host stays queued behind the held one, so a lost queue shows as well.
    const hosts = Array.from({ length: 8 }, () => {
      const contexts: { background?: boolean; wakeHiddenSinceMs?: number }[] = []
      const host = { live: 0, contexts }
      const spec: WindowVisibilitySubscriptionSpec = {
        subscribe: async (_isCurrent, { background, wakeHiddenSinceMs }) => {
          contexts.push({ background, wakeHiddenSinceMs })
          host.live += 1
          return { unsubscribe: () => (host.live -= 1) }
        }
      }
      return { host, spec }
    })
    const live = (): number[] => hosts.map(({ host }) => host.live)
    const parking = installWindowVisibilitySubscriptionParking(
      hosts.map(({ spec }) => spec),
      { visibilityResumeStaggerMs: 100 }
    )
    await vi.advanceTimersByTimeAsync(0)
    setVisible(false)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(live()).toEqual([0, 0, 0, 0, 0, 0, 0, 0])

    setVisible(true)
    await vi.advanceTimersByTimeAsync(50)
    setVisible(false)
    const hiddenAtMs = Date.now()
    parking.wakeWhileHidden([4], 10_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(live()).toEqual([1, 0, 0, 0, 1, 0, 0, 0])
    expect(hosts[4]!.host.contexts.at(-1)).toEqual({
      background: true,
      wakeHiddenSinceMs: hiddenAtMs
    })
    // The hosts it jumped keep their turns until the park.
    await vi.advanceTimersByTimeAsync(250)
    expect(live()).toEqual([1, 1, 1, 1, 1, 0, 0, 0])

    await vi.advanceTimersByTimeAsync(5_000)
    expect(live()).toEqual([0, 0, 0, 0, 1, 0, 0, 0])
    setVisible(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(live()).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
    parking()
    expect(live()).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
    expect(vi.getTimerCount()).toBe(0)
  })
})
