import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  projectSessionTabs,
  type ProjectedSessionTabs
} from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { loadChatTabLayout } from './agent-session-tab-layout'

/** Saved session.tabs rows from a partition, with or without a window or main surface graph. */
export function projectSavedSessionTabsOf(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  worktreeId: string
): ProjectedSessionTabs | null {
  const { layout, desktopView, facts } = loadChatTabLayout(hostId, session, worktreeId).loaded
  const workspace = layout.workspaces[worktreeId]
  return workspace ? projectSessionTabs(worktreeId, workspace, desktopView, facts, false) : null
}
