// Where a workspace card's closed chats sit among its open agent rows, and how many of them show.
import type { AgentSessionClosedChat } from '#shared/agent-session/agent-session-wire'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'

export const SHOWN_CLOSED_CHATS = 3

export type WorktreeAgentListItem =
  | { kind: 'open'; paneKey: string }
  | { kind: 'closed'; chat: AgentSessionClosedChat }

/** A host's listed chats less those an open row shows; Done ones come newest first. */
export function splitListedChats(
  listed: readonly AgentSessionClosedChat[],
  open: readonly { paneKey: string }[]
): { closed: AgentSessionClosedChat[]; done: AgentSessionClosedChat[] } {
  const closed: AgentSessionClosedChat[] = []
  const done: AgentSessionClosedChat[] = []
  if (listed.length > 0) {
    const openSessionIds = new Set(open.map((row) => chatPaneKeySessionId(row.paneKey)))
    for (const chat of listed) {
      if (!openSessionIds.has(chat.sessionId)) {
        const list = chat.doneAt === undefined ? closed : done
        list.push(chat)
      }
    }
    done.sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))
  }
  return { closed, done }
}

/**
 * Open rows keep their order, and each closed chat goes before the first open row created after it.
 * `listed` is in creation order. Done chats take no place among them.
 */
export function arrangeWorktreeAgentList(
  open: readonly { paneKey: string; placedAt: number }[],
  listed: readonly AgentSessionClosedChat[],
  showAll: boolean
): { items: WorktreeAgentListItem[]; closedCount: number; done: AgentSessionClosedChat[] } {
  const { closed, done } = splitListedChats(listed, open)
  const recent = new Set(
    showAll
      ? closed
      : [...closed].sort((a, b) => b.closedAt - a.closedAt).slice(0, SHOWN_CLOSED_CHATS)
  )
  const shown = closed.filter((chat) => recent.has(chat))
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
  return { items, closedCount: closed.length, done }
}
