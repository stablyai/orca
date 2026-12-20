import { useEffect, useMemo, useRef, type ReactElement } from 'react'
import { createUnreadBadgeCountSelector } from '@/attention/unread/unread-badge-count-selector'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFloatingWorkspaceHasUnread } from '@/store/workspaces/floating/floating-workspace-unread-selector'

function setUnreadDockBadgeCountBestEffort(count: number): void {
  const setBadge = window.api?.app?.setUnreadDockBadgeCount
  if (!setBadge) {
    return
  }
  void setBadge(count).catch(() => {
    // Dock sync is best-effort chrome; stale badge state should not affect app use.
  })
}

function ActiveUnreadDockBadgeSync({
  floatingTerminalOpen
}: {
  floatingTerminalOpen: boolean
}): null {
  const selectUnreadBadgeCount = useMemo(() => createUnreadBadgeCountSelector(), [])
  // Why capped here: past 99+ the Dock cannot show a change, so this component need not rerender for one.
  const unreadWorkspaceCount = useAppStore((s) => Math.min(100, selectUnreadBadgeCount(s)))
  // Why: the floating terminal has no workspace flag, so it counts exactly while its launcher shows the dot.
  // Skipped while the panel is open or the count is capped, where it cannot change the label.
  const floatingTerminalHasUnread = useAppStore(
    (s) =>
      !floatingTerminalOpen &&
      unreadWorkspaceCount < 100 &&
      s.settings?.floatingTerminalEnabled === true &&
      selectFloatingWorkspaceHasUnread(s)
  )
  // Why capped: the Dock shows 99+ above 99, so larger counts would send without a visible change.
  const unreadCount = Math.min(100, unreadWorkspaceCount + (floatingTerminalHasUnread ? 1 : 0))

  useEffect(() => {
    setUnreadDockBadgeCountBestEffort(unreadCount)
  }, [unreadCount])

  return null
}

/** Renders nothing; its own subscription keeps count changes from rerendering the App root, and when off it mounts no badge selector. */
export function UnreadDockBadgeSync({
  floatingTerminalOpen
}: {
  floatingTerminalOpen: boolean
}): ReactElement | null {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.notifications?.dockUnreadBadge === true
  )
  const wasEnabledRef = useRef(false)

  // Clear only when the user turns the setting off; window teardown hands off in main via UnreadDockBadgeCoordinator.
  useEffect(() => {
    if (enabled) {
      wasEnabledRef.current = true
      return
    }

    // Clear stale badges when this window starts with the setting disabled. A badge can
    // outlive the renderer that created it, including after Notification Center dismissal.
    if (wasEnabledRef.current) {
      wasEnabledRef.current = false
    }
    setUnreadDockBadgeCountBestEffort(0)
  }, [enabled])

  if (!enabled) {
    return null
  }
  return <ActiveUnreadDockBadgeSync floatingTerminalOpen={floatingTerminalOpen} />
}
