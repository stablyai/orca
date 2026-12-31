import { resolveNativeChatSessionFolder } from '@/components/native-chat/pane/routing/native-chat-tab-directory'
import type { NotesAgent } from '@/lib/agent-session/messaging/notes-send-agent-targets'
import type { AppState } from '@/store/types'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { parsePtySessionId } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { resolveNotesPathForAgent } from './notes-placement-workspace'

/** The workspace an agent works in: one dragged to another workspace keeps the folder it started in.
 *  Null when it works elsewhere but names no workspace: a chat, or a terminal on a paired computer. */
export function agentWorkspaceId(
  state: AppState,
  shownIn: string,
  agent: NotesAgent
): string | null {
  const target = agent.messageTarget
  if (target.kind === 'structured-session') {
    const folder = resolveNativeChatSessionFolder(state, agent.tabId, shownIn)
    const shownPath = selectKnownWorktreeById(state, shownIn)?.path
    return folder &&
      shownPath &&
      normalizeRuntimePathForComparison(folder) !== normalizeRuntimePathForComparison(shownPath)
      ? null
      : shownIn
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
  if (worksIn === worktreeId) {
    return null
  }
  // Without the agent's own workspace, the notes' workspace decides whether paths need their WSL form.
  const known = selectKnownWorktreeById(state, worksIn) ? worksIn : null
  return resolveNotesPathForAgent(state, worktreeId, known ?? worktreeId)
}
