// A hidden window's parked streams resume for a host's agent-attention notice, then park again (#70636).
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
  const generations: number[] = []
  const spec: WindowVisibilitySubscriptionSpec = {
    subscribe: vi.fn(async (_isCurrent, { visibilityGeneration }) => {
      generations.push(visibilityGeneration)
      return { unsubscribe }
    })
  }
  return { spec, unsubscribe, generations }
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

  it('resumes parked streams while hidden and parks them again after the hold', async () => {
    const { spec, unsubscribe, generations } = liveSpec()
    const onVisibilityResume = vi.fn()
    const parking = installWindowVisibilitySubscriptionParking([spec], { onVisibilityResume })
    await vi.advanceTimersByTimeAsync(0)
    expect(spec.subscribe).toHaveBeenCalledTimes(1)

    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(unsubscribe).toHaveBeenCalledTimes(1)

    parking.wakeWhileHidden(10_000)
    await vi.advanceTimersByTimeAsync(0)
    // The wake is a resume: the host answers with a fresh inventory the resume path reconciles.
    expect(spec.subscribe).toHaveBeenCalledTimes(2)
    expect(generations[1]).toBeGreaterThan(0)
    expect(onVisibilityResume).toHaveBeenCalledWith({
      visibilityGeneration: generations[1],
      restartingSpecIndexes: [0]
    })

    await vi.advanceTimersByTimeAsync(9_999)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    // The usual hide grace runs after the hold; the wake must not have widened it.
    await vi.advanceTimersByTimeAsync(500)
    expect(unsubscribe).toHaveBeenCalledTimes(2)

    // The next reveal resumes under a newer generation than the wake's.
    setVisible(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(spec.subscribe).toHaveBeenCalledTimes(3)
    expect(generations[2]).toBeGreaterThan(generations[1])
    parking()
  })

  it('extends one hold for repeated notices instead of restarting streams', async () => {
    const { spec, unsubscribe } = liveSpec()
    const parking = installWindowVisibilitySubscriptionParking([spec])
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)

    parking.wakeWhileHidden(10_000)
    await vi.advanceTimersByTimeAsync(6_000)
    parking.wakeWhileHidden(10_000)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(spec.subscribe).toHaveBeenCalledTimes(2)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4_500)
    expect(unsubscribe).toHaveBeenCalledTimes(2)
    parking()
  })

  it('does nothing for a shown window, whose streams are already live', async () => {
    const { spec, unsubscribe } = liveSpec()
    const parking = installWindowVisibilitySubscriptionParking([spec])
    await vi.advanceTimersByTimeAsync(0)
    parking.wakeWhileHidden(10_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(spec.subscribe).toHaveBeenCalledTimes(1)

    // Hiding right after still parks on the normal grace; no hold was left behind.
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    parking()
  })

  it('keeps streams live through the hold when the window hides during it', async () => {
    const { spec, unsubscribe } = liveSpec()
    const parking = installWindowVisibilitySubscriptionParking([spec])
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    parking.wakeWhileHidden(10_000)
    setVisible(true)
    setVisible(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_500)
    expect(unsubscribe).toHaveBeenCalledTimes(2)
    parking()
  })

  it('cancels a pending hold on dispose', async () => {
    const { spec, unsubscribe } = liveSpec()
    const parking = installWindowVisibilitySubscriptionParking([spec])
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    parking.wakeWhileHidden(10_000)
    await vi.advanceTimersByTimeAsync(0)
    parking()
    expect(unsubscribe).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})
