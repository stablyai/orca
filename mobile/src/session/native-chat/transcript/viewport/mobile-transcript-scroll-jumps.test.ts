import { describe, expect, it } from 'vitest'
import { resolvePlaceKeeperPendingScroll } from './use-mobile-native-chat-place-keeper'
import { shouldJumpToTailAfterSend } from './use-mobile-native-chat-send-with-pin'

describe('resolvePlaceKeeperPendingScroll', () => {
  it('does not treat a spontaneous jump to 0 from far above the tail as reachedTail', () => {
    expect(
      resolvePlaceKeeperPendingScroll({
        top: 0,
        notedTop: -2400,
        pendingScroll: 2400,
        resting: true,
        scrollDir: 'idle'
      })
    ).toEqual({ reachedTail: false, effectivePending: 0 })

    expect(
      resolvePlaceKeeperPendingScroll({
        top: 0,
        notedTop: -1200,
        pendingScroll: 1200,
        resting: false,
        scrollDir: 'up'
      })
    ).toEqual({ reachedTail: false, effectivePending: 0 })
  })

  it('adopts reachedTail when near the tail or actively scrolling downward', () => {
    expect(
      resolvePlaceKeeperPendingScroll({
        top: 0,
        notedTop: -40,
        pendingScroll: 40,
        resting: true,
        scrollDir: 'idle'
      })
    ).toEqual({ reachedTail: true, effectivePending: 40 })

    expect(
      resolvePlaceKeeperPendingScroll({
        top: 0,
        notedTop: -900,
        pendingScroll: 900,
        resting: false,
        scrollDir: 'down'
      })
    ).toEqual({ reachedTail: true, effectivePending: 900 })
  })

  it('preserves pendingScroll unchanged while away from the tail edge', () => {
    expect(
      resolvePlaceKeeperPendingScroll({
        top: -600,
        notedTop: -800,
        pendingScroll: 200,
        resting: false,
        scrollDir: 'down'
      })
    ).toEqual({ reachedTail: false, effectivePending: 200 })
  })
})

describe('shouldJumpToTailAfterSend', () => {
  it('skips jumpToTail when the reader scrolled away while send was in flight', () => {
    expect(shouldJumpToTailAfterSend({ pinnedMine: false, startEpoch: 2, currentEpoch: 3 })).toBe(
      false
    )
    expect(shouldJumpToTailAfterSend({ pinnedMine: true, startEpoch: 2, currentEpoch: 2 })).toBe(
      false
    )
    expect(shouldJumpToTailAfterSend({ pinnedMine: false, startEpoch: 2, currentEpoch: 2 })).toBe(
      true
    )
    expect(
      shouldJumpToTailAfterSend({ pinnedMine: false, startEpoch: 2, currentEpoch: undefined })
    ).toBe(true)
  })
})
