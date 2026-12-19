import { normalize } from 'node:path'
import { lstat, realpath, stat } from 'node:fs/promises'
import type { Store } from '../../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  getRuntimePathBasename,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { getWorktreeMirrorDistro } from '../../../workspaces/execution-host/project-runtime-git-options'
import { stillNamesRegisteredCheckoutAsync } from '../../../workspaces/catalog/folder-upgrade-worktree-path'
import { gitListingDrivePathSpelling } from '../../../git/worktrees/catalog/worktree-path-comparison'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings,
  workspaceRootMirrorsIntoWsl
} from '../paths/worktree-logic'
import { shouldEmitBoundedWarning } from '../bounded-warning-dedupe'
import { resolveWorktreeCommonGitDirectory } from './worktree-common-git-directory'
import type {
  WorktreeBaseRepoWatchConfig,
  WorktreeBaseWatchKind,
  WorktreeBaseWatchTarget
} from './worktree-base-directory-event-filter'

const missingRootWarnings = new Set<string>()
const skippedWslWarnings = new Set<string>()

export const WORKTREE_BASE_TARGET_RESOLUTION_CONCURRENCY = 8

function normalizeWatchKey(pathValue: string): string {
  return normalizeRuntimePathForComparison(normalize(pathValue))
}

async function canonicalizeExistingPath(pathValue: string): Promise<string> {
  try {
    return await realpath(pathValue)
  } catch {
    return normalize(pathValue)
  }
}

async function resolvePrimaryCheckoutPath(repo: Repo): Promise<string> {
  const gitRoot = repo.folderUpgradeGitRootPath
  if (
    typeof gitRoot === 'string' &&
    gitRoot &&
    (await stillNamesRegisteredCheckoutAsync(repo, gitRoot))
  ) {
    return repo.path
  }
  if (process.platform === 'win32') {
    const repoLink = await lstat(repo.path).catch(() => null)
    // Git for Windows keeps NTFS junctions un-resolved in `--show-toplevel`.
    if (repoLink?.isSymbolicLink()) {
      return gitListingDrivePathSpelling(normalize(repo.path))
    }
  }
  return gitListingDrivePathSpelling(await canonicalizeExistingPath(repo.path))
}

async function addTarget(
  targets: Map<string, WorktreeBaseWatchTarget>,
  kind: WorktreeBaseWatchKind,
  pathValue: string,
  config: WorktreeBaseRepoWatchConfig,
  primaryWorktreePath?: string
): Promise<void> {
  const watchedPath =
    kind === 'git-root-recovery' ? pathValue : await canonicalizeExistingPath(pathValue)
  const key = `${kind}:local:${normalizeWatchKey(watchedPath)}`
  const existing = targets.get(key)
  if (existing) {
    existing.repos.set(config.repoId, config)
    existing.primaryWorktreePath ??= primaryWorktreePath
    return
  }
  targets.set(key, {
    key,
    kind,
    path: watchedPath,
    repos: new Map([[config.repoId, config]]),
    ...(primaryWorktreePath ? { primaryWorktreePath } : {})
  })
}

function warnSkippedWslRoot(repoId: string, workspaceRoot: string): void {
  if (shouldEmitBoundedWarning(skippedWslWarnings, `${repoId}:${workspaceRoot}`)) {
    console.warn(`[worktree-base-watcher] skipping WSL worktree root watcher for ${workspaceRoot}`)
  }
}

async function maybeAddBaseTarget(
  targets: Map<string, WorktreeBaseWatchTarget>,
  repo: Repo,
  settings: GlobalSettings,
  mirrorDistro: string | undefined
): Promise<void> {
  // UNC watching is unreliable; distro repos have no native target, but mirrored Windows repos retain their Git-common watch.
  // Why before the root: resolving it probes the distro's home, which boots a stopped distro.
  if (isWslBackedPath(repo.path)) {
    warnSkippedWslRoot(repo.id, repo.path)
    return
  }
  const pathSettings = getWorktreePathSettings(repo, settings, mirrorDistro)
  const config = {
    repoId: repo.id,
    repoName: getRuntimePathBasename(repo.path).replace(/\.git$/, ''),
    nestWorkspaces: pathSettings.nestWorkspaces,
    headMovesNeedListing: mirrorDistro !== undefined
  }
  // A root mirrored into WSL is a UNC path either way; probing the distro's home (which can kill a
  // booting distro) would only lead to the same skip, so keep just the Git-common watch.
  const mirrorsIntoWsl = workspaceRootMirrorsIntoWsl(repo.path, pathSettings)
  const workspaceRoot = mirrorsIntoWsl ? null : computeWorkspaceRoot(repo.path, pathSettings)
  if (workspaceRoot === null || isWslBackedPath(workspaceRoot)) {
    warnSkippedWslRoot(repo.id, workspaceRoot ?? repo.path)
  } else {
    try {
      if ((await stat(workspaceRoot)).isDirectory()) {
        await addTarget(targets, 'base', workspaceRoot, config)
      }
    } catch {
      const key = normalizeWatchKey(workspaceRoot)
      if (shouldEmitBoundedWarning(missingRootWarnings, key)) {
        console.warn(`[worktree-base-watcher] worktree root unavailable: ${workspaceRoot}`)
      }
    }
  }

  const commonDir = await resolveWorktreeCommonGitDirectory(repo)
  if (commonDir?.kind === 'unavailable') {
    await addTarget(targets, 'git-root-recovery', repo.path, config)
  } else if (commonDir && !isWslBackedPath(commonDir.path)) {
    const primaryWorktreePath = commonDir.isPrimaryCheckout
      ? await resolvePrimaryCheckoutPath(repo)
      : undefined
    await addTarget(targets, 'git-common', commonDir.path, config, primaryWorktreePath)
  }
}

async function resolveRepoTargets(
  repo: Repo,
  settings: GlobalSettings,
  mirrorDistro: string | undefined
): Promise<Map<string, WorktreeBaseWatchTarget>> {
  const targets = new Map<string, WorktreeBaseWatchTarget>()
  if (isFolderRepo(repo)) {
    return targets
  }
  // Desktop watches can inspect only locally owned disk paths.
  if (getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
    await maybeAddBaseTarget(targets, repo, settings, mirrorDistro)
  }
  return targets
}

function mergeRepoTargets(
  targets: Map<string, WorktreeBaseWatchTarget>,
  repoTargets: Map<string, WorktreeBaseWatchTarget>
): void {
  for (const [key, target] of repoTargets) {
    const existing = targets.get(key)
    if (!existing) {
      targets.set(key, target)
      continue
    }
    for (const [repoId, config] of target.repos) {
      existing.repos.set(repoId, config)
    }
    existing.primaryWorktreePath ??= target.primaryWorktreePath
  }
}

export async function buildWorktreeBaseDirectoryWatchTargets(
  store: Store
): Promise<Map<string, WorktreeBaseWatchTarget>> {
  const settings = store.getSettings()
  const resolvedRepoTargets = await mapWithConcurrency(
    store.getRepos(),
    WORKTREE_BASE_TARGET_RESOLUTION_CONCURRENCY,
    (repo) => resolveRepoTargets(repo, settings, getWorktreeMirrorDistro(store, repo))
  )
  const targets = new Map<string, WorktreeBaseWatchTarget>()
  for (const repoTargets of resolvedRepoTargets) {
    mergeRepoTargets(targets, repoTargets)
  }
  return targets
}

export function clearWorktreeBaseDirectoryWatchTargetWarnings(): void {
  missingRootWarnings.clear()
  skippedWslWarnings.clear()
}
