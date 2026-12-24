import type { JjRefreshResult, JjWorkspaceState } from '../../../shared/jj/jj-workspace-state'

type JjWorkspaceArgs = { worktreePath: string; connectionId?: string }

export type JjApi = {
  /** Reads jj's last snapshot; never asks jj to record the files on disk. */
  workspaceState: (args: JjWorkspaceArgs) => Promise<JjWorkspaceState>
  /** An explicit user refresh: jj records the files on disk, then the state is read. */
  refreshWorkspace: (args: JjWorkspaceArgs) => Promise<JjRefreshResult>
}
