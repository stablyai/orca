import { chatPaneKeySessionId } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { folderIdOfSelector } from '../../../../src/shared/workspace/identity/workspace-scope'
import type { MobileChatMoveSource } from '../../session/chat-move/use-mobile-chat-move'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

const MOVABLE_AGENTS = new Set(['claude', 'codex'])

/** The one Claude or Codex conversation a git workspace moves with; null when it has none or several,
 *  or is a folder workspace, which has no branch to carry. Same rule as the desktop sidebar's. */
export function workspaceChatMoveSource(row: Worktree): MobileChatMoveSource | null {
  if (folderIdOfSelector(row.worktreeId) !== undefined) {
    return null
  }
  const chats = (row.agents ?? []).filter(
    (agent) => agent.parentPaneKey === null && MOVABLE_AGENTS.has(agent.agentType ?? '')
  )
  const only = chats.length === 1 ? chats[0] : undefined
  if (!only) {
    return null
  }
  const sessionId = chatPaneKeySessionId(only.paneKey)
  return sessionId
    ? { kind: 'chat', sessionId }
    : { kind: 'terminal', paneKey: only.paneKey, worktreeId: row.worktreeId }
}
