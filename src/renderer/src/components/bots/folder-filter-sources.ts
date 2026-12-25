import type { AppStateView } from '@/store/retained-views/app-state-view'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { botHostTarget } from '@/lib/bot-hosts'
import { subscribeBotAttention } from '@/lib/bot-catalog-attention'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { subscribeBotNeedsYou } from './bot-needs-you-published'
import { rowMembers, type FolderListRow } from './folder-filter-state'

/** What wakes the list reader while a folder filter is on: status rows of this window's homes (the
 *  agent-status projection), the host feed of homes another window owns (same split as the dot
 *  badge), unread completion markers, and — for S-DOT-7 — a needs-you count appearing or clearing
 *  (published count, attention, bot catalog) so the G keep rule re-runs on the next frame. */
export function subscribeFilterSources(
  view: AppStateView,
  rows: readonly FolderListRow[],
  listener: () => void
): () => void {
  const statuses = view.getState().agentStatusByPaneKey
  const homeKeys = new Set<string>()
  const feeds = new Map<string, ReturnType<typeof getStructuredAgentSessionStatusFeed>>()
  for (const row of rows) {
    for (const member of rowMembers(row)) {
      if (member.kind === 'bot' && !member.bot.paused) {
        const homeKey = folderWorkspaceKey(member.home.id)
        if (isWorkspaceOwnedByThisWindow(homeKey, member.bot.hostId)) {
          homeKeys.add(homeKey)
        } else {
          feeds.set(homeKey, getStructuredAgentSessionStatusFeed(botHostTarget(member.bot.hostId)))
        }
      }
    }
  }
  const stops = Array.from(homeKeys, (homeKey) =>
    statuses.projection.subscribe(`keys\0${homeKey}`, listener)
  )
  for (const feed of feeds.values()) {
    stops.push(feed.activate())
    stops.push(
      feed.subscribe(() => {
        listener()
      })
    )
  }
  stops.push(statuses.subscribeChanges(listener))
  stops.push(subscribeAppStoreKeys(['unreadAgentCompletionPanes'], listener))
  stops.push(subscribeBotNeedsYou(() => listener()))
  stops.push(subscribeBotAttention(() => listener()))
  stops.push(subscribeToBotChanges(() => listener()))
  return () => stops.forEach((stop) => stop())
}
