import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getHostSettingOverride } from '../../../../shared/execution-host/host-setting-overrides'
import { resolveWslRepoWorktreeBasePath } from '../../../../shared/file-access/wsl-paths'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreePathSettings } from './worktree-path-settings'

export type WorktreeBasePathRepo = Pick<
  Repo,
  'path' | 'worktreeBasePath' | 'executionHostId' | 'connectionId'
>

/** A per-project location or a host Workspace Directory is an explicit root, not the client default. */
export function hasConfiguredWorktreeLocation(
  repo: WorktreeBasePathRepo,
  settings: WorktreePathSettings
): boolean {
  return Boolean(getRepoWorktreeBasePath(repo) || getHostDefaultWorktreeLocation(repo, settings))
}

function getHostDefaultWorktreeLocation(
  repo: WorktreeBasePathRepo,
  settings: WorktreePathSettings
): string | undefined {
  return getHostSettingOverride(settings, getRepoExecutionHostId(repo), 'defaultWorktreeLocation')
}

export function getEffectiveWorktreeBasePath(
  repo: WorktreeBasePathRepo,
  settings: WorktreePathSettings
): string {
  const basePath = getRepoWorktreeBasePath(repo)
  if (basePath !== undefined) {
    return resolveWslRepoWorktreeBasePath(repo.path, basePath)
  }
  // Per-host Workspace Directory outranks the client default. A remote host cannot reuse a desktop path.
  return getHostDefaultWorktreeLocation(repo, settings) ?? settings.workspaceDir
}

function getRepoWorktreeBasePath(repo: Pick<Repo, 'worktreeBasePath'>): string | undefined {
  const trimmed = repo.worktreeBasePath?.trim()
  return trimmed || undefined
}
