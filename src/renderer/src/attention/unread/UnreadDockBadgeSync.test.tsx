// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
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

  const setUnreadDockBadgeCount = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(window, 'api', {
    value: {
      ...originalApi,
      app: {
        ...originalApi?.app,
        setUnreadDockBadgeCount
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
  expect(unreadReads).toBe(0)

  act(() => {
    useAppStore.setState({
      worktreesByRepo: {
        'repo-1': [trackedUnreadRow('repo-1::/a'), trackedUnreadRow('repo-1::/b')]
      }
    })
  })
  expect(setUnreadDockBadgeCount).toHaveBeenCalledTimes(1)
  expect(unreadReads).toBe(0)

  // Turning the setting on mounts the selector, counts, and publishes the badge.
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

  // Turning it back off clears the badge to 0 and drops the subscription so further writes do no work.
  act(() => {
    useAppStore.setState({
      settings: {
        ...defaultSettings,
        notifications: { ...defaultSettings.notifications, dockUnreadBadge: false }
      }
    })
  })
  expect(setUnreadDockBadgeCount).toHaveBeenLastCalledWith(0)

  const readsAfterOff = unreadReads
  const callsAfterOff = setUnreadDockBadgeCount.mock.calls.length
  act(() => {
    useAppStore.setState({
      worktreesByRepo: { 'repo-1': [trackedUnreadRow('repo-1::/c')] }
    })
  })
  expect(unreadReads).toBe(readsAfterOff)
  expect(setUnreadDockBadgeCount.mock.calls.length).toBe(callsAfterOff)
})
