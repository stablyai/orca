import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeWorktreeScanResult } from './repo-worktree-resolution-scan'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

export type RuntimeManagedWorktreeQueryDependencies = {
  getStore(): RuntimeStore | null
  /** With a repo, that repo's rows and perhaps others; it must not wait on the fleet-wide scan. */
  listResolved(repo?: Repo): Promise<ResolvedWorktree[]>
  resolveRepo(selector: string): Promise<Repo>
  selectRepos(selector: string): Repo[]
  scanRepo(repo: Repo): Promise<RuntimeWorktreeScanResult>
  /** Hosts this runtime has repos or workspaces on, so a host with no rows is still named. */
  listKnownHostIds(): Iterable<ExecutionHostId>
}
