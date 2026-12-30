import { homedir } from 'node:os'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { RepoProjectHostSetupMethod } from '../../../shared/project/project-types'
import { FORK_SYNC_MODES, type Repo } from '../../../shared/repository/repo-types'
import {
  dropUnless,
  REPO_UPDATE_CHECKS,
  type RepoUpdate
} from '../../../shared/rpc-contract/projects/repo-update'
import type { HookSettingsChange } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { GitRemoteIdentity } from '../../../shared/git/remotes/git-remote-identity'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'

/** What the store takes: a client's update plus the fields only this host sets. */
export type StoredRepoUpdate = Omit<RepoUpdate, keyof HookSettingsChange> &
  Partial<
    Pick<
      Repo,
      | 'gitRemoteIdentity'
      | 'folderUpgradeGitRootPath'
      | 'keepFolderKind'
      | 'executionHostId'
      | 'forgottenWorktreePaths'
      | 'projectHostSetupMethod'
      | 'linkedFolderProjectId'
    >
  >

export function sanitizeGitRemoteIdentity(value: unknown): GitRemoteIdentity | null | undefined {
  // Null means resolved with no usable remote; absence means identity probing is pending.
  if (value === null) {
    return null
  }
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const candidate: {
    canonicalKey?: unknown
    remoteName?: unknown
    remoteUrl?: unknown
    webOrigin?: unknown
  } = value
  const canonicalKey =
    typeof candidate.canonicalKey === 'string' ? candidate.canonicalKey.trim() : ''
  const remoteName = typeof candidate.remoteName === 'string' ? candidate.remoteName.trim() : ''
  const remoteUrl = typeof candidate.remoteUrl === 'string' ? candidate.remoteUrl.trim() : ''
  const webOrigin =
    typeof candidate.webOrigin === 'string' && /^https?:\/\/[^/\\@?#\s]+$/.test(candidate.webOrigin)
      ? candidate.webOrigin
      : undefined
  return canonicalKey && remoteName && remoteUrl
    ? { canonicalKey, remoteName, remoteUrl, ...(webOrigin ? { webOrigin } : {}) }
    : undefined
}

export function sanitizeRepoProjectHostSetupMethod(
  value: unknown
): RepoProjectHostSetupMethod | undefined {
  return value === 'imported-existing-folder' || value === 'cloned' ? value : undefined
}

export function sanitizeForkSyncMode(value: unknown): Repo['forkSyncMode'] | undefined {
  return FORK_SYNC_MODES.find((mode) => mode === value)
}

/** A raw ~ resolves inside the repo (#34944); a row owned by another host keeps it for that host's home. */
export function expandWorktreeBasePathHome(
  repo: Pick<Repo, 'connectionId' | 'executionHostId' | 'worktreeBasePath'>
): string | undefined {
  return typeof repo.worktreeBasePath === 'string' &&
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    ? expandLeadingHomePath(repo.worktreeBasePath, homedir())
    : repo.worktreeBasePath
}

export const STORED_REPO_UPDATE_CHECKS = {
  ...REPO_UPDATE_CHECKS,
  gitRemoteIdentity: dropUnless(sanitizeGitRemoteIdentity),
  projectHostSetupMethod: dropUnless(sanitizeRepoProjectHostSetupMethod)
}
