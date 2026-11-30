import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type {
  DetectedWorktree,
  GitWorktreeInfo,
  WorktreeHeadIdentity
} from '../../../../shared/worktree/types'
import type { WorktreeBasePollEvent } from '../../../ipc/worktrees/creation/worktree-base-directory-poller'
import type { RepoWorktreeRow } from '../../../runtime/workspaces/catalog/repo-worktree-row-resolution'

export type FolderUpgradeCandidate = {
  repoId: string
  path: string
}

export type FolderUpgradeOutcome = 'upgraded' | 'blocked' | 'untrusted' | 'rejected'

export type SerializedHeadIdentityScope = {
  all: boolean
  primary: boolean
  listing: boolean
  entryNames: string[]
}

export type HostSetupOwnershipMeta = {
  projectId?: string
  hostId?: ExecutionHostId
  projectHostSetupId?: string
}

export type DetectedGitListingSettings = Pick<
  GlobalSettings,
  'worktreeVisibilityDefaults' | 'workspaceDir' | 'nestWorkspaces' | 'workspaceDirHistory'
>

export type ProjectResolvedRepoInput = {
  repo: Repo
  expectedHostId: ExecutionHostId
  worktrees: GitWorktreeInfo[]
  metaById: Record<string, WorktreeMeta>
}

export type WorktreeCatalogWorkerRequest =
  | {
      type: 'gitCommon:start'
      id: number
      commonDirPath: string
      pollIntervalMs: number
      includePrimary: boolean
      statusRefPaths: string[]
      visible: boolean
      options: {
        reconciliationFullScanEveryTicks?: number
        minOnDemandScanIntervalMs?: number
        hasRootMissingCallback?: boolean
      }
    }
  | { type: 'gitCommon:poke'; id: number }
  | {
      type: 'gitCommon:visibility'
      id: number
      visible: boolean
      becameVisible?: boolean
      hidden?: boolean
    }
  | { type: 'gitCommon:statusRefPaths'; id: number; statusRefPaths: string[] }
  | { type: 'gitCommon:stop'; id: number }
  | {
      type: 'gitCommonPrimary:start'
      id: number
      commonDirPath: string
      pollIntervalMs: number
      includePrimary: boolean
      statusRefPaths: string[]
      visible: boolean
    }
  | {
      type: 'gitCommonPrimary:visibility'
      id: number
      visible: boolean
      becameVisible?: boolean
    }
  | { type: 'gitCommonPrimary:statusRefPaths'; id: number; statusRefPaths: string[] }
  | { type: 'gitCommonPrimary:stop'; id: number }
  | {
      type: 'folderUpgrade:sync'
      candidates: FolderUpgradeCandidate[]
      pollIntervalMs: number
      idlePollIntervalMs: number
      visible: boolean
      becameVisible?: boolean
      wake?: boolean
    }
  | {
      type: 'folderUpgrade:result'
      repoId: string
      path: string
      signature: string
      result: FolderUpgradeOutcome
    }
  | { type: 'folderUpgrade:stop' }
  | {
      type: 'headIdentity:read'
      reqId: number
      cacheId: number
      commonDirPath: string
      scope: SerializedHeadIdentityScope
    }
  | { type: 'headIdentity:disposeCache'; cacheId: number }
  | {
      type: 'listing:buildDetectedGit'
      reqId: number
      repo: Repo
      settings: DetectedGitListingSettings
      gitWorktrees: GitWorktreeInfo[]
      metaById: Record<string, WorktreeMeta>
      hostSetupOwnership: HostSetupOwnershipMeta
    }
  | {
      type: 'listing:projectResolvedRows'
      reqId: number
      repos: ProjectResolvedRepoInput[]
      lineageById: Record<string, WorktreeLineage>
    }

export type WorktreeCatalogWorkerResponse =
  | { type: 'gitCommon:started'; id: number }
  | { type: 'gitCommon:events'; id: number; events: WorktreeBasePollEvent[] }
  | { type: 'gitCommon:fullScan'; id: number }
  | { type: 'gitCommon:rootMissing'; id: number; initial: boolean }
  | { type: 'gitCommonPrimary:started'; id: number }
  | { type: 'gitCommonPrimary:events'; id: number; events: WorktreeBasePollEvent[] }
  | { type: 'gitCommonPrimary:fullScan'; id: number }
  | { type: 'folderUpgrade:markerDetected'; repoId: string; path: string; signature: string }
  | {
      type: 'headIdentity:result'
      reqId: number
      identities: WorktreeHeadIdentity[]
      complete: boolean
      headlessEntryKeys: string[]
    }
  | { type: 'headIdentity:error'; reqId: number; message: string }
  | {
      type: 'listing:buildDetectedGitResult'
      reqId: number
      detected: DetectedWorktree[]
      backfillNeededIds: string[]
    }
  | { type: 'listing:buildDetectedGitError'; reqId: number; message: string }
  | {
      type: 'listing:projectResolvedRowsResult'
      reqId: number
      rowsByRepoIndex: RepoWorktreeRow[][]
    }
  | { type: 'listing:projectResolvedRowsError'; reqId: number; message: string }
