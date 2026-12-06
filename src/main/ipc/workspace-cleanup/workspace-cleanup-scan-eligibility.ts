import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { resolveWorkspaceCleanupPolicy } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { Worktree } from '../../../shared/worktree/types'
import { getPersistedWorkspaceCleanupActivityAt } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { isWorkspaceInactiveForCleanup } from './workspace-cleanup-candidate'

type CleanupActivity = Pick<Worktree, 'isArchived' | 'lastActivityAt'>

export function workspaceCleanupInactivityCheck(
  settings: Pick<GlobalSettings, 'workspaceCleanupPolicy'>,
  repo: Pick<Repo, 'workspaceCleanupPolicy'>,
  scannedAt: number
): (workspace: CleanupActivity) => boolean {
  const { rules } = resolveWorkspaceCleanupPolicy(settings, repo)
  const timeRules = [rules.inactive, rules.unchanged].filter((rule) => rule.enabled)
  const minimumIdleMs =
    timeRules.length > 0
      ? Math.min(...timeRules.map((rule) => rule.afterDays)) * 86_400_000
      : undefined
  return (workspace) => isWorkspaceInactiveForCleanup(workspace, scannedAt, minimumIdleMs)
}

/** Preserve suggestion-only broad scans for older clients; full-list coverage requires explicit opt-in. */
export function shouldScanBroadWorkspaceCleanupWorktree(args: {
  includeAllWorkspaces: boolean
  repoIsFolder: boolean
  worktree: Worktree
  scannedAt: number
  isInactive?: (workspace: CleanupActivity) => boolean
}): boolean {
  const { includeAllWorkspaces, repoIsFolder, worktree, scannedAt } = args
  if (includeAllWorkspaces) {
    return true
  }
  if (repoIsFolder || worktree.isMainWorktree) {
    return false
  }
  // Use persisted stamps before the expensive filesystem activity refinement.
  const workspace = {
    isArchived: worktree.isArchived,
    lastActivityAt: getPersistedWorkspaceCleanupActivityAt(worktree)
  }
  return args.isInactive
    ? args.isInactive(workspace)
    : isWorkspaceInactiveForCleanup(workspace, scannedAt)
}
