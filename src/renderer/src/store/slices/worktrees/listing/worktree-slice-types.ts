import type { StateCreator } from 'zustand'
import type { AppState } from '../../../types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type {
  DetectedWorktree,
  DetectedWorktreeListResult,
  GitPushTarget,
  Worktree
} from '../../../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../../../shared/worktree/meta-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { DirectSshAuthority } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import type { HostQualifiedDetectedWorktreeResult } from '../../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { RepoKind } from '../../../../../../shared/repository/repo-types'
import type {
  WorkspaceLineage,
  WorktreeLineage
} from '../../../../../../shared/worktree/lineage-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type WorktreeSliceGet = Parameters<StateCreator<AppState>>[1]
export type WorktreeSliceSet = Parameters<StateCreator<AppState, [], [], WorktreeSlice>>[0]

export type BackgroundRuntimeRefreshOptions = {
  reuseRecentCompatibilityFailure?: boolean
}

export type DetectedWorktreeRefreshOptions = BackgroundRuntimeRefreshOptions & {
  executionHostId: ExecutionHostId
  repoKind?: RepoKind
  waitForStartupBatch?: () => Promise<void>
  requireAuthoritative?: boolean
  directSshAuthority?: DirectSshAuthority
  // Each caller’s purge snapshot needs its own teardown; never share it with coalesced scan state (#10562).
  connectionId?: string | null
  knownWorktreeIds?: readonly string[]
  // Why a callback: staleness is judged against the client's live applied version, which a
  // create or remove reply can advance while the listing is in flight.
  isStaleCatalogPublication?: (result: DetectedWorktreeListResult) => boolean
  // A reconnect retry has its own generation, even if the provider rejects without a result.
  onRuntimeAttempt?: (authority: NonNullable<WorktreeCatalogAuthority['runtimeAuthority']>) => void
  // Start a new listing instead of joining one in flight (it may predate a published metadata write).
  forceFresh?: boolean
}

export type AdmittedDetectedWorktreeRefresh = {
  status: 'admitted'
  result: DetectedWorktreeListResult
  repoKind?: RepoKind
  providerResult?: HostQualifiedDetectedWorktreeResult
  providerSequence?: number
  executionHostId: ExecutionHostId
  directSshAuthority?: DirectSshAuthority
  runtimeAuthority?: {
    environmentId: string
    connectionGeneration: number
    runtimeConnectionGeneration: number
  }
}

export type WorktreeCatalogAuthority = Pick<
  AdmittedDetectedWorktreeRefresh,
  'executionHostId' | 'directSshAuthority' | 'runtimeAuthority'
> & { pairingRevision?: number }

export type DetectedWorktreeRefreshOutcome =
  | AdmittedDetectedWorktreeRefresh
  | {
      status: 'not-admitted'
      error?: unknown
      providerResult: HostQualifiedDetectedWorktreeResult
      executionHostId: ExecutionHostId
      directSshAuthority?: DirectSshAuthority
    }

export type WorktreeWithLineage = Worktree & {
  parentWorktreeId?: string | null
  childWorktreeIds?: string[]
  lineage?: WorktreeLineage | null
  /** worktree.show/set: the host's workspace record; older hosts omit it. */
  workspaceLineage?: WorkspaceLineage | null
}

export type WorktreeHostMatchOptions = {
  unhostedWorktreesMatchHost?: boolean
}

export type RepoHostSummary = {
  count: number
  onlyHostId?: ExecutionHostId
}

export type WorktreeLineageUpdateResult = {
  target: RuntimeClientTarget
  /** The written row's host as the store stamps it, so a same-id twin on another host stays put. */
  hostId: ExecutionHostId
  lineage: WorktreeLineage | null
  /** The host's own workspace record (a folder parent has no worktree lineage); absent from older hosts. */
  workspaceLineage?: WorkspaceLineage | null
  updatedRemoteWorktree?: WorktreeWithLineage
}

export type RuntimeWorktreeMetaUpdates = Omit<Partial<WorktreeMeta>, 'pushTarget'> & {
  pushTarget?: GitPushTarget | null
}

export type FencedWorktreeMergeArgs = {
  repoId: string
  hostId: ExecutionHostId
  ownerWasMissingAtStart: boolean
  missingDirectSshOwnerReposSnapshot?: AppState['repos']
  requestStartedWorktrees: readonly Worktree[] | undefined
  requestStartedDetectedWorktrees?: readonly DetectedWorktree[]
  setup?: ProjectHostSetup
  refresh: AdmittedDetectedWorktreeRefresh
  purgeRemovedWorktrees?: boolean
}
