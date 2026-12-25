import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  RuntimeWorktreeScanOptions,
  RuntimeWorktreeScanResult
} from './repo-worktree-resolution-scan'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

export type DetectedWorktreeQueryOptions = {
  defaultsSupported?: boolean
  acceptRepoCatalogKind?: boolean
  observationOnly?: boolean
  verifyNow?: boolean
  /** Write verification reports shared import keys without listing withheld checkouts. */
  ambiguousImportKeys?: Set<string>
}

export type RuntimeManagedWorktreeQueryDependencies = {
  getStore(): RuntimeStore | null
  listResolved(): Promise<ResolvedWorktree[]>
  resolveRepo(selector: string): Promise<Repo>
  selectRepos(selector: string): Repo[]
  scanRepo(repo: Repo, options: RuntimeWorktreeScanOptions): Promise<RuntimeWorktreeScanResult>
  /** Hosts this runtime has repos or workspaces on, so a host with no rows is still named. */
  listKnownHostIds(): Iterable<ExecutionHostId>
}
