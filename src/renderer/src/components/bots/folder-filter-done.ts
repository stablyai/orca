import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { AppStateView } from '@/store/retained-views/app-state-view'
import type { Bot } from '../../../../shared/bot-types'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'

export type DoneHit = { bot: Bot; paneKey: string; at: number }

/** A folder's done sessions that still carry an unread marker, newest end first; ties keep a
 *  stable pane-key order so repeated clicks walk the same sequence. */
export function doneHits(
  state: ReturnType<AppStateView['getState']>,
  members: readonly Entry[]
): DoneHit[] {
  const statuses = state.agentStatusByPaneKey
  const unread = state.unreadAgentCompletionPanes
  const seen = new Set<string>()
  const hits: DoneHit[] = []
  for (const member of members) {
    if (member.kind !== 'bot' || member.bot.paused) {
      continue
    }
    const worktreeId = folderWorkspaceKey(member.home.id)
    for (const row of statuses.projection.entries(worktreeId, statuses)) {
      if (row.state !== 'done' || !unread[row.paneKey] || seen.has(row.paneKey)) {
        continue
      }
      // CR7-2: terminal panes count in the folder bell too (useFolderRunning counts every done row
      // with a marker), so navigation keeps them: chat panes open their session, terminal panes
      // activate their pane in the hook.
      seen.add(row.paneKey)
      hits.push({
        bot: member.bot,
        paneKey: row.paneKey,
        at: row.turnEndedAt ?? row.updatedAt ?? 0
      })
    }
  }
  return hits.sort((a, b) => b.at - a.at || a.paneKey.localeCompare(b.paneKey))
}
