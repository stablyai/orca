import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { Bot } from '#shared/bots/core/bot-record-schemas'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { structuredAgentSessionIdOfTab } from '#shared/agent-session/view/structured-agent-session-tab'
import { movedPtyWorkspace } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isTeammatePty } from '../../terminal/records/pty-audience'

/** The workspace a terminal's hook row is filed under: its terminal's, which is a teammate's own
 *  for theirs. A row from a terminal not known here, in an agent's Home (any host) or naming no
 *  workspace while agents exist, is dropped: it may be a teammate's, and the owner's is never told
 *  on a guess. A chat's row is the chat's own. */
export function hookRowWorkspace(
  row: { paneKey: string; worktreeId?: string; connectionId?: string | null },
  pty: RuntimePtyWorktreeRecord | null,
  listBots: () => readonly Bot[]
): string | undefined | null {
  if (pty) {
    // The process still names the workspace it started in after its tab moved to another.
    return isTeammatePty(pty.ptyId, pty) || movedPtyWorkspace(pty.ptyId)
      ? pty.worktreeId
      : row.worktreeId
  }
  if (structuredAgentSessionIdOfTab(parsePaneKey(row.paneKey)?.tabId ?? '') !== null) {
    return row.worktreeId
  }
  const agents = listBots()
  if (!row.worktreeId) {
    return agents.length > 0 ? null : row.worktreeId
  }
  const home = parseWorkspaceKey(row.worktreeId)
  const agentsHome =
    home?.type === 'folder' &&
    agents.some((bot) => bot.folderWorkspaceId === home.folderWorkspaceId)
  return agentsHome ? null : row.worktreeId
}
