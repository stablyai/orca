import { findNativeChatMovedCheckout } from '@/components/native-chat/pane/routing/native-chat-moved-checkout'
import type { NotesAgent } from '@/lib/agent-session/messaging/notes-send-agent-targets'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { AppState } from '@/store/types'
import { parsePtySessionId } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { resolveNotesPathForAgent } from './notes-placement-workspace'

/** The workspace an agent works in: one dragged to another workspace keeps the folder it started in.
 *  Null for a moved terminal whose id names no workspace, as on a paired computer. */
export function agentWorkspaceId(
  state: AppState,
  shownIn: string,
  agent: NotesAgent
): string | null {
  const target = agent.messageTarget
  if (target.kind === 'structured-session') {
    const hostId = getKnownExecutionHostIdForWorktree(state, shownIn)
    return findNativeChatMovedCheckout(state, agent.tabId, shownIn, hostId)?.id ?? shownIn
  }
  const layout = state.terminalLayoutsByTabId[target.tabId]
  const ptyId = layout?.ptyIdsByLeafId?.[target.leafId]
  const moved = ptyId !== undefined && layout?.movedPtyIdsByLeafId?.[target.leafId] === ptyId
  return moved ? parsePtySessionId(ptyId).worktreeId : shownIn
}

/** Spells a path of `worktreeId` for an agent shown there; null while the agent works there too. */
export function resolveMovedAgentPath(
  state: AppState,
  worktreeId: string,
  agent: NotesAgent
): ((filePath: string) => string) | null {
  const worksIn =
    agent.worksIn === undefined ? agentWorkspaceId(state, worktreeId, agent) : agent.worksIn
  return worksIn === worktreeId
    ? null
    : resolveNotesPathForAgent(state, worktreeId, worksIn ?? worktreeId)
}
