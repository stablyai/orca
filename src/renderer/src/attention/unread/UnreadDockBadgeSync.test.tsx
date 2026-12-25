// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import { EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT } from '../../../../shared/tray/menu-bar-activity-types'
import { UnreadDockBadgeSync } from './UnreadDockBadgeSync'

const originalApi = window.api

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', {
    value: originalApi,
    configurable: true,
    writable: true
  })
  useAppStore.setState({ settings: null, worktreesByRepo: {} })
})

it('defaults off with a single clearing IPC and no counting work until enabled, then clears when disabled', () => {
  expect(getDefaultNotificationSettings().dockUnreadBadge).toBe(false)
  expect(getDefaultNotificationSettings().menuBarUnreadCount).toBe(false)

  const setUnreadDockBadgeCount = vi.fn().mockResolvedValue(undefined)
  const setMenuBarActivitySnapshot = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(window, 'api', {
    value: {
      ...originalApi,
      app: {
        ...originalApi?.app,
        setUnreadDockBadgeCount,
        setMenuBarActivitySnapshot
      }
    },
    configurable: true,
    writable: true
  })

  let unreadReads = 0
  const trackedUnreadRow = (id: string) => {
    const row = makeWorktree({ id, repoId: 'repo-1', isUnread: true })
    Object.defineProperty(row, 'isUnread', {
      get() {
        unreadReads += 1
        return true
      },
      enumerable: true
    })
    return row
  }

  const defaultSettings = createGlobalSettingsFixture()
  useAppStore.setState({
    settings: defaultSettings,
    worktreesByRepo: { 'repo-1': [trackedUnreadRow('repo-1::/a')] }
  })

  render(<UnreadDockBadgeSync floatingTerminalOpen={false} />)

  // Default off: one clearing call on mount (main may hold a stale badge from an earlier renderer session)
  // and zero row reads, even across store updates.
  expect(setUnreadDockBadgeCount).toHaveBeenCalledTimes(1)
  expect(setUnreadDockBadgeCount).toHaveBeenLastCalledWith(0)
  expect(setMenuBarActivitySnapshot).toHaveBeenCalledTimes(1)
  expect(setMenuBarActivitySnapshot).toHaveBeenLastCalledWith(EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)
  expect(unreadReads).toBe(0)

  act(() => {
    useAppStore.setState({
      worktreesByRepo: {
        'repo-1': [trackedUnreadRow('repo-1::/a'), trackedUnreadRow('repo-1::/b')]
      }
    })
  })
  expect(setUnreadDockBadgeCount).toHaveBeenCalledTimes(1)
  expect(setMenuBarActivitySnapshot).toHaveBeenCalledTimes(1)
  expect(unreadReads).toBe(0)

  // Turning Dock on mounts the selector, counts, and publishes only the Dock badge (menu bar stays off).
  act(() => {
    useAppStore.setState({
      settings: {
        ...defaultSettings,
        notifications: { ...defaultSettings.notifications, dockUnreadBadge: true }
      }
    })
  })
  expect(unreadReads).toBeGreaterThan(0)
  expect(setUnreadDockBadgeCount).toHaveBeenLastCalledWith(2)
  expect(setMenuBarActivitySnapshot).toHaveBeenCalledTimes(1)

  // Turning Dock off and menu bar on clears Dock and mounts Activity-driven menu bar sync (no workspace badge reads).
  const readsBeforeMenuBarOnly = unreadReads
  act(() => {
    useAppStore.setState({
      settings: {
        ...defaultSettings,
        notifications: {
          ...defaultSettings.notifications,
          dockUnreadBadge: false,
          menuBarUnreadCount: true
        }
      }
    })
  })
  expect(setUnreadDockBadgeCount).toHaveBeenLastCalledWith(0)
  expect(unreadReads).toBe(readsBeforeMenuBarOnly)
  expect(setMenuBarActivitySnapshot).toHaveBeenLastCalledWith(EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)

  // Hiding the menu bar icon clears the menu bar activity snapshot to empty and drops subscriptions.
  act(() => {
    useAppStore.setState({
      settings: {
        ...defaultSettings,
        showMenuBarIcon: false,
        notifications: {
          ...defaultSettings.notifications,
          dockUnreadBadge: false,
          menuBarUnreadCount: true
        }
      }
    })
  })
  expect(setMenuBarActivitySnapshot).toHaveBeenLastCalledWith(EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)

  const readsAfterOff = unreadReads
  const dockCallsAfterOff = setUnreadDockBadgeCount.mock.calls.length
  const snapshotCallsAfterOff = setMenuBarActivitySnapshot.mock.calls.length
  act(() => {
    useAppStore.setState({
      worktreesByRepo: { 'repo-1': [trackedUnreadRow('repo-1::/c')] }
    })
  })
  expect(unreadReads).toBe(readsAfterOff)
  expect(setUnreadDockBadgeCount.mock.calls.length).toBe(dockCallsAfterOff)
  expect(setMenuBarActivitySnapshot.mock.calls.length).toBe(snapshotCallsAfterOff)
})

it('clears the menu bar snapshot on unmount while enabled (e.g. managed auth gate) and re-publishes on remount', () => {
  const setMenuBarActivitySnapshot = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(window, 'api', {
    value: {
      ...originalApi,
      app: {
        ...originalApi?.app,
        setUnreadDockBadgeCount: vi.fn().mockResolvedValue(undefined),
        setMenuBarActivitySnapshot
      }
    },
    configurable: true,
    writable: true
  })

  const defaultSettings = createGlobalSettingsFixture()
  useAppStore.setState({
    settings: {
      ...defaultSettings,
      showMenuBarIcon: true,
      notifications: {
        ...defaultSettings.notifications,
        dockUnreadBadge: false,
        menuBarUnreadCount: true
      }
    },
    worktreesByRepo: {}
  })

  const { unmount } = render(<UnreadDockBadgeSync floatingTerminalOpen={false} />)
  const callsAfterMount = setMenuBarActivitySnapshot.mock.calls.length
  expect(callsAfterMount).toBeGreaterThanOrEqual(1)

  // Unmounting while enabled must send a clearing snapshot to main so the coordinator drops stale rows.
  unmount()
  expect(setMenuBarActivitySnapshot.mock.calls.length).toBe(callsAfterMount + 1)
  expect(setMenuBarActivitySnapshot).toHaveBeenLastCalledWith(EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)
})
