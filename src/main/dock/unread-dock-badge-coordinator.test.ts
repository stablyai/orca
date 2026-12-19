import { describe, expect, it, vi } from 'vitest'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import {
  UnreadDockBadgeCoordinator,
  type UnreadDockBadgeWindowRef
} from './unread-dock-badge-coordinator'

describe('UnreadDockBadgeCoordinator', () => {
  it('keeps main as active driver while open, hands off seamlessly when main closes, and clears when the last full window closes', () => {
    let live: UnreadDockBadgeWindowRef[] = [
      { windowKey: MAIN_WINDOW_KEY, webContentsId: 1 },
      { windowKey: 'win-2', webContentsId: 2 }
    ]
    const applyCount = vi.fn()
    const coordinator = new UnreadDockBadgeCoordinator({
      getLiveFullWindows: () => live,
      applyCount
    })

    // Main drives while open; secondary reports are stored without clobbering main.
    coordinator.reportCount(1, 3)
    expect(applyCount).toHaveBeenCalledTimes(1)
    expect(applyCount).toHaveBeenLastCalledWith(3)

    coordinator.reportCount(2, 5)
    expect(applyCount).toHaveBeenCalledTimes(1)

    // Non-full/unknown senders are ignored.
    coordinator.reportCount(99, 0)
    expect(applyCount).toHaveBeenCalledTimes(1)

    // Main closes while win-2 stays open: win-2 immediately takes over with its count (never flashing 0).
    live = [{ windowKey: 'win-2', webContentsId: 2 }]
    coordinator.dropWindow(1)
    expect(applyCount).toHaveBeenCalledTimes(2)
    expect(applyCount).toHaveBeenLastCalledWith(5)

    // Subsequent updates from win-2 keep driving the badge while main is closed.
    coordinator.reportCount(2, 7)
    expect(applyCount).toHaveBeenCalledTimes(3)
    expect(applyCount).toHaveBeenLastCalledWith(7)

    // Main reopens and reports: main regains driver ownership.
    live = [
      { windowKey: 'win-2', webContentsId: 2 },
      { windowKey: MAIN_WINDOW_KEY, webContentsId: 3 }
    ]
    coordinator.reportCount(3, 2)
    expect(applyCount).toHaveBeenCalledTimes(4)
    expect(applyCount).toHaveBeenLastCalledWith(2)

    // Closing both remaining windows clears the badge to 0 only when the last full window goes away.
    live = [{ windowKey: 'win-2', webContentsId: 2 }]
    coordinator.dropWindow(3)
    expect(applyCount).toHaveBeenLastCalledWith(7)

    live = []
    coordinator.dropWindow(2)
    expect(applyCount).toHaveBeenLastCalledWith(0)
  })

  it('keeps Needs you on the badge after the last window closes and drops it when the setting is off', () => {
    let live: UnreadDockBadgeWindowRef[] = [{ windowKey: MAIN_WINDOW_KEY, webContentsId: 1 }]
    const applyCount = vi.fn()
    const coordinator = new UnreadDockBadgeCoordinator({
      getLiveFullWindows: () => live,
      applyCount
    })

    coordinator.reportCount(1, 3)
    coordinator.setNeedsYouCount(2)
    expect(applyCount).toHaveBeenLastCalledWith(5)

    live = []
    coordinator.dropWindow(1)
    expect(applyCount).toHaveBeenLastCalledWith(2)

    coordinator.refresh()
    expect(applyCount).toHaveBeenLastCalledWith(2)

    coordinator.setBadgeEnabled(false)
    expect(applyCount).toHaveBeenLastCalledWith(0)
  })

  it('hands off during a main renderer crash while a secondary window stays open', () => {
    const live: UnreadDockBadgeWindowRef[] = [
      { windowKey: MAIN_WINDOW_KEY, webContentsId: 1 },
      { windowKey: 'win-2', webContentsId: 2 }
    ]
    const applyCount = vi.fn()
    const coordinator = new UnreadDockBadgeCoordinator({
      getLiveFullWindows: () => live,
      applyCount
    })

    coordinator.reportCount(1, 4)
    coordinator.reportCount(2, 4)
    expect(applyCount).toHaveBeenCalledTimes(1)
    expect(applyCount).toHaveBeenLastCalledWith(4)

    // Main's BrowserWindow is still live during render-process-gone, so dropping its count hands off to win-2 without flashing 0.
    coordinator.dropWindow(1)
    expect(applyCount).toHaveBeenCalledTimes(1)

    coordinator.reportCount(2, 6)
    expect(applyCount).toHaveBeenCalledTimes(2)
    expect(applyCount).toHaveBeenLastCalledWith(6)
  })
})
