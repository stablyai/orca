import { useEffect, useMemo, type ReactElement } from 'react'
import { createUnreadBadgeCountSelector } from '@/attention/unread/unread-badge-count-selector'
import { useRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFloatingWorkspaceHasUnread } from '@/store/workspaces/floating/floating-workspace-unread-selector'
import {
  ActiveMenuBarActivitySync,
  clearMenuBarActivitySnapshotBestEffort
} from './ActiveMenuBarActivitySync'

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
  const relayedWslCopies = useRelayedWslCopies()
  const unreadWorkspaceCount = useAppStore((s) =>
    Math.min(100, selectUnreadBadgeCount(s, relayedWslCopies))
  )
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
  // Why tri-state: null while settings have not loaded, so a reload with the badge on does not flash 0.
  const dockEnabled = useAppStoreKey('settings', (settings) =>
    settings ? settings.notifications?.dockUnreadBadge === true : null
  )
  const menuBarEnabled = useAppStoreKey('settings', (settings) =>
    settings
      ? settings.notifications?.menuBarUnreadCount === true && settings.showMenuBarIcon !== false
      : null
  )

  // Why: main keeps the last applied count across renderer reloads, so a badge left by an earlier session
  // would never clear if we only reset on an observed on->off transition. Clear whenever loaded and off.
  useEffect(() => {
    if (dockEnabled === false) {
      setUnreadDockBadgeCountBestEffort(0)
    }
  }, [dockEnabled])

  useEffect(() => {
    if (menuBarEnabled === false) {
      clearMenuBarActivitySnapshotBestEffort()
    }
  }, [menuBarEnabled])

  if (dockEnabled !== true && menuBarEnabled !== true) {
    return null
  }
  return (
    <>
      {dockEnabled === true ? (
        <ActiveUnreadDockBadgeSync floatingTerminalOpen={floatingTerminalOpen} />
      ) : null}
      {menuBarEnabled === true ? <ActiveMenuBarActivitySync /> : null}
    </>
  )
}
