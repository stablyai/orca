import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { AdmittedDetectedWorktreeRefresh } from './worktree-slice-types'

export type WorktreeRefreshResult = {
  repoId: string
  hostId: ExecutionHostId
  refresh: AdmittedDetectedWorktreeRefresh | null
  failure?: { error: unknown; connectionId: string | null }
}
