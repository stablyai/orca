import type { AppStateView } from '@/store/retained-views/app-state-view'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { botHostTarget, botRefKey } from '@/lib/bot-hosts'
import { subscribeBotAttention } from '@/lib/bot-catalog-attention'
import { readLiveBotHostIds, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { subscribeBotNeedsYou } from './needs-you/bot-needs-you-published'
import { rowMembers, type FolderListRow } from './folder-filter-state'

/** What wakes the list reader while a folder filter is on: status rows of this window's homes (the
 *  agent-status projection), the host feed of homes another window owns (same split as the dot
 *  badge), unread completion markers, and — for S-DOT-7 — a needs-you count appearing or clearing
 *  for a bot this table holds (published count, attention, the catalog's live hosts) so the G keep
 *  rule re-runs on the next frame. */
export function subscribeFilterSources(
  view: AppStateView,
  rows: readonly FolderListRow[],
  listener: () => void
): () => void {
  const statuses = view.getState().agentStatusByPaneKey
  const homeKeys = new Set<string>()
  const feeds = new Map<string, ReturnType<typeof getStructuredAgentSessionStatusFeed>>()
  // Only the bots this table holds can change what it draws: a catalog broadcast for another bot
  // or another host leaves the reader alone (WC-B).
  const botKeys = new Set<string>()
  const hostIds = new Set<string>()
  for (const row of rows) {
    for (const member of rowMembers(row)) {
      if (member.kind !== 'bot') {
        continue
      }
      botKeys.add(botRefKey(member.bot))
      hostIds.add(member.bot.hostId)
      if (member.bot.paused) {
        continue
      }
      const homeKey = folderWorkspaceKey(member.home.id)
      if (isWorkspaceOwnedByThisWindow(homeKey, member.bot.hostId)) {
        homeKeys.add(homeKey)
      } else {
        feeds.set(homeKey, getStructuredAgentSessionStatusFeed(botHostTarget(member.bot.hostId)))
      }
    }
  }
  const stops = Array.from(homeKeys, (homeKey) =>
    statuses.projection.subscribe(`keys\0${homeKey}`, listener)
  )
  // A host feed carries every home on its host; wake only when this feed's home (now or before)
  // owns a session in the change — the same filter as subscribeHomeFeed (WC-2).
  for (const [homeKey, feed] of feeds) {
    const tracked = new Set<string>()
    const refresh = (): void => {
      tracked.clear()
      for (const summary of feed.getSnapshot().values()) {
        if (summary.workspaceId === homeKey) {
          tracked.add(summary.sessionId)
        }
      }
    }
    refresh()
    stops.push(feed.activate())
    stops.push(
      feed.subscribe((change) => {
        const relevant =
          change === null ||
          Array.from(change).some(
            (sessionId) =>
              tracked.has(sessionId) ||
              feed.getSnapshot().get(sessionId)?.workspaceId === homeKey
          )
        if (relevant) {
          refresh()
          listener()
        }
      })
    )
  }
  stops.push(statuses.subscribeChanges(listener))
  stops.push(subscribeAppStoreKeys(['unreadAgentCompletionPanes'], listener))
  stops.push(
    subscribeBotNeedsYou((key) => {
      if (botKeys.has(key)) {
        listener()
      }
    })
  )
  stops.push(
    subscribeBotAttention((key) => {
      if (botKeys.has(key)) {
        listener()
      }
    })
  )
  // The catalog broadcasts whole lists; only a host this table's bots live on coming or going can
  // change how they read (owned home vs host feed), so only that wakes the reader.
  let liveHosts = readLiveBotHostIds()
  stops.push(
    subscribeToBotChanges(() => {
      const now = readLiveBotHostIds()
      if (now === liveHosts) {
        return
      }
      const was = liveHosts
      liveHosts = now
      if (now.some((id) => hostIds.has(id)) || was.some((id) => hostIds.has(id))) {
        listener()
      }
    })
  )
  return () => stops.forEach((stop) => stop())
}
