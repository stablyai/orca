import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { chatPaneKeySessionId } from '../../../../../../shared/agent-session/view/chat-pane-address'
import type { ChatMoveSource } from '../../../native-chat/pane/move/chat-move-actions'

/** A Claude or Codex conversation in a workspace that a host move can carry. */
export type WorkspaceMovableChat = {
  key: string
  label: string
  source: ChatMoveSource
  /** The agent is in a turn: the move cuts it and the agent resumes there. */
  busy: boolean
}

const MOVABLE_AGENTS = new Set(['claude', 'codex'])

function rowChat(worktreeId: string, row: DashboardAgentRow): WorkspaceMovableChat | null {
  const agent = row.entry.agentType ?? row.agentType
  if (row.rowSource === 'subagent' || !MOVABLE_AGENTS.has(agent)) {
    return null
  }
  const label = row.tab.customTitle || row.tab.title
  const busy = row.state === 'working'
  const sessionId = chatPaneKeySessionId(row.paneKey)
  if (sessionId) {
    return { key: sessionId, label, source: { kind: 'chat', sessionId }, busy }
  }
  // A terminal moves only once it holds a conversation the target can resume.
  if (!row.entry.providerSession) {
    return null
  }
  return {
    key: row.paneKey,
    label,
    source: { kind: 'terminal', paneKey: row.paneKey, worktreeId },
    busy
  }
}

/** The workspace's movable chats: live agent rows, plus native chats with no live status yet. */
export function workspaceMovableChats(
  worktreeId: string,
  rows: readonly DashboardAgentRow[],
  tabs: readonly Tab[]
): WorkspaceMovableChat[] {
  const chats = rows.flatMap((row) => rowChat(worktreeId, row) ?? [])
  const known = new Set(chats.map((chat) => chat.key))
  for (const tab of tabs) {
    if (
      tab.contentType === 'agent-session' &&
      MOVABLE_AGENTS.has(tab.agentSessionAgent ?? '') &&
      !known.has(tab.entityId)
    ) {
      known.add(tab.entityId)
      chats.push({
        key: tab.entityId,
        label: tab.customLabel || tab.label,
        source: { kind: 'chat', sessionId: tab.entityId },
        busy: false
      })
    }
  }
  return chats
}

/** The chat an agent row names, when it can move. */
export function agentRowMovableChat(
  chats: readonly WorkspaceMovableChat[],
  paneKey: string
): WorkspaceMovableChat | null {
  const sessionId = chatPaneKeySessionId(paneKey)
  return chats.find((chat) => chat.key === (sessionId ?? paneKey)) ?? null
}
