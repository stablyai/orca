import { describe, expect, it, vi } from 'vitest'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT,
  type MenuBarActivitySnapshot
} from '../../shared/tray/menu-bar-activity-types'
import { MenuBarActivityCoordinator } from './unread-menu-bar-coordinator'
import type { UnreadDockBadgeWindowRef } from './unread-dock-badge-coordinator'

vi.mock('../tray/system-tray', () => ({
  setTrayUnreadCount: vi.fn(),
  setTrayActivitySnapshot: vi.fn()
}))

const sampleSnapshot = (title: string): MenuBarActivitySnapshot => ({
  unreadTotal: 1,
  unread: [
    {
      key: `pane:${title}`,
      title,
      status: 'needs-you',
      target: {
        kind: 'workspace',
        worktreeId: 'repo-1::/a',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        paneKey: 'tab-1:0'
      }
    }
  ],
  workingTotal: 0,
  working: []
})

describe('MenuBarActivityCoordinator', () => {
  it('deduplicates identical snapshots, hands off across windows without flashing empty, and clears when all full windows close', () => {
    let live: UnreadDockBadgeWindowRef[] = [
      { windowKey: MAIN_WINDOW_KEY, webContentsId: 1 },
      { windowKey: 'win-2', webContentsId: 2 }
    ]
    const applySnapshot = vi.fn()
    const coordinator = new MenuBarActivityCoordinator({
      getLiveFullWindows: () => live,
      applySnapshot
    })

    const snapA = sampleSnapshot('Task A')
    const snapB = sampleSnapshot('Task B')

    coordinator.reportSnapshot(1, snapA)
    expect(applySnapshot).toHaveBeenCalledTimes(1)
    expect(applySnapshot).toHaveBeenLastCalledWith(snapA)

    // Equal payload from the active driver does not re-apply.
    coordinator.reportSnapshot(1, sampleSnapshot('Task A'))
    expect(applySnapshot).toHaveBeenCalledTimes(1)

    // Secondary report is stored without overriding main.
    coordinator.reportSnapshot(2, snapB)
    expect(applySnapshot).toHaveBeenCalledTimes(1)

    // Main closes: win-2 seamlessly takes over without flashing empty.
    live = [{ windowKey: 'win-2', webContentsId: 2 }]
    coordinator.dropWindow(1)
    expect(applySnapshot).toHaveBeenCalledTimes(2)
    expect(applySnapshot).toHaveBeenLastCalledWith(snapB)

    // Last full window closes: clears menu bar items back to empty.
    live = []
    coordinator.dropWindow(2)
    expect(applySnapshot).toHaveBeenCalledTimes(3)
    expect(applySnapshot).toHaveBeenLastCalledWith(EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)
  })
})
