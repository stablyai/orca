import { useEffect, useMemo, useSyncExternalStore, type ReactElement } from 'react'
import { getFolderWorkspaceHostIdentity } from '#shared/folder-workspaces/folder-workspace-worktree'
import { createUnreadBadgeCountSelector } from '@/attention/unread/unread-badge-count-selector'
import { readBotRoster, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { useRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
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
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
  const bots = useSyncExternalStore(subscribeToBotChanges, readBotRoster)
  const liveHosts = useLiveBotHostIds(botsEnabled)
  const botHomes = useMemo(() => {
    const live = new Set(liveHosts)
    const homes = new Set<string>()
    for (const { folderWorkspaceId, hostId } of bots) {
      if (live.has(hostId)) {
        homes.add(
          getFolderWorkspaceHostIdentity({ id: folderWorkspaceId, executionHostId: hostId })
        )
      }
    }
    return homes
  }, [bots, liveHosts])
  // Why capped here: past 99+ the Dock cannot show a change, so this component need not rerender for one.
  const relayedWslCopies = useRelayedWslCopies()
  const unreadWorkspaceCount = useAppStore((s) =>
    Math.min(100, selectUnreadBadgeCount(s, relayedWslCopies, botHomes))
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
  const enabled = useAppStoreKey('settings', (settings) =>
    settings ? settings.notifications?.dockUnreadBadge === true : null
  )

  // Why: main keeps the last applied count across renderer reloads, so a badge left by an earlier session
  // would never clear if we only reset on an observed on->off transition. Clear whenever loaded and off.
  useEffect(() => {
    if (enabled === false) {
      setUnreadDockBadgeCountBestEffort(0)
    }
  }, [enabled])

  if (enabled !== true) {
    return null
  }
  return <ActiveUnreadDockBadgeSync floatingTerminalOpen={floatingTerminalOpen} />
}
