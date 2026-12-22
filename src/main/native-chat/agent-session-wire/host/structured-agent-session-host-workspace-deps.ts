import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

export type StructuredAgentSessionHostWorkspaceDeps = {
  /** Execution-host path for a new floating session. */
  resolveWorkspacePath?: (workspaceId: string) => Promise<string>
  /** Scoped incremental path resolver sharing one repo/folder/metadata lookup across calls. */
  createWorkspacePathResolver?: () => (workspaceId: string) => Promise<string | null>
  /** Multi-repo project default agent directory for a newly created chat, if distinct and present. */
  resolveProjectAgentLaunchDirectory?: (workspaceId: string) => Promise<string | undefined>
  /** Whether Orca no longer has the workspace a chat ran in; absent: never. */
  isWorkspaceGone?: (workspaceId: string, hostId: ExecutionHostId) => boolean
}
