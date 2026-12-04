import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { DetectedWorktree, GitWorktreeInfo } from '../../../../shared/worktree/types'

export type DetectedListingSettingsSnapshot = Pick<
  GlobalSettings,
  'worktreeVisibilityDefaults' | 'workspaceDir' | 'nestWorkspaces' | 'workspaceDirHistory'
>

export type HostSetupOwnershipMeta = {
  projectId?: string
  hostId?: Repo['executionHostId']
  projectHostSetupId?: string
}

export type BuildDetectedGitWorktreesRequest = {
  type: 'listing:buildDetectedGit'
  reqId: number
  repo: Repo
  settings: DetectedListingSettingsSnapshot
  gitWorktrees: GitWorktreeInfo[]
  metaById: Record<string, WorktreeMeta>
  hostSetupOwnership: HostSetupOwnershipMeta
}

export type BuildDetectedGitWorktreesResult = {
  type: 'listing:buildDetectedGitResult'
  reqId: number
  detected: DetectedWorktree[]
  backfillNeededIds: string[]
}

export type WorktreeCatalogWorkerResponse =
  | BuildDetectedGitWorktreesResult
  | { type: 'listing:buildDetectedGitError'; reqId: number; message: string }
