// Where a workspace card's closed chats sit among its open agent rows, and how many of them show.
import type { AgentSessionClosedChat } from '../../../../../../shared/agent-session/agent-session-wire'
import { chatPaneKeySessionId } from '../../../../../../shared/agent-session/view/chat-pane-address'

export const SHOWN_CLOSED_CHATS = 3

export type WorktreeAgentListItem =
  | { kind: 'open'; paneKey: string }
  | { kind: 'closed'; chat: AgentSessionClosedChat }

/**
 * Open rows keep their order, and each closed chat goes before the first open row created after it.
 * `closed` is in creation order; a chat that is also open is only listed open.
 */
export function arrangeWorktreeAgentList(
  open: readonly { paneKey: string; placedAt: number }[],
  closed: readonly AgentSessionClosedChat[],
  showAll: boolean
): { items: WorktreeAgentListItem[]; closedCount: number } {
  const openSessionIds = new Set(open.map((row) => chatPaneKeySessionId(row.paneKey)))
  const listed = closed.filter((chat) => !openSessionIds.has(chat.sessionId))
  const recent = new Set(
    showAll
      ? listed
      : [...listed].sort((a, b) => b.closedAt - a.closedAt).slice(0, SHOWN_CLOSED_CHATS)
  )
  const shown = listed.filter((chat) => recent.has(chat))
  const items: WorktreeAgentListItem[] = []
  let next = 0
  for (const row of open) {
    while (next < shown.length && shown[next].createdAt < row.placedAt) {
      items.push({ kind: 'closed', chat: shown[next++] })
    }
    items.push({ kind: 'open', paneKey: row.paneKey })
  }
  for (const chat of shown.slice(next)) {
    items.push({ kind: 'closed', chat })
  }
  return { items, closedCount: listed.length }
}
