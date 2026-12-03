import { useEffect, useMemo, type ReactElement } from 'react'
import { createUnreadBadgeCountSelector } from '@/attention/unread/unread-badge-count-selector'
import { useAppStore } from '@/store/index'
import { selectFloatingWorkspaceHasUnread } from '@/store/workspaces/floating/floating-workspace-unread-selector'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'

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
  useEffect(() => () => setUnreadDockBadgeCountBestEffort(0), [])

  return null
}

/** Renders nothing; its own subscription keeps count changes from rerendering the App root, and when off it mounts no badge selector. */
export function UnreadDockBadgeSync({
  floatingTerminalOpen
}: {
  floatingTerminalOpen: boolean
}): ReactElement | null {
  const enabled = useAppStore((s) => s.settings?.notifications?.dockUnreadBadge === true)
  // W25: The Dock badge stays aggregate and is driven solely by the main window so secondary windows never clobber it on close.
  if (!enabled || currentWindowKey() !== MAIN_WINDOW_KEY) {
    return null
  }
  return <ActiveUnreadDockBadgeSync floatingTerminalOpen={floatingTerminalOpen} />
}
