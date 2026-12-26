import { getWorktreeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '../../../../../../shared/repository/repo-host-identity'
import { detectedWorktreesForNotice } from './external-worktree-notice-owner'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type {
  WorktreeVisibilityDefaults,
  Repo
} from '../../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getRepoOwnerWorktreeVisibilityDefaults } from '../../../../store/slices/worktrees/listing/worktree-visibility-defaults-by-host'
import type { DetectedWorktreeListResult, Worktree } from '../../../../../../shared/worktree/types'
import { getHiddenExternalWorktrees as getHiddenImportedWorktrees } from '../../../../../../shared/worktree/visibility/external-worktree-inbox'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import {
  indexHiddenProjects,
  isRepoHiddenFromProjects,
  withoutHiddenFilterRepoIds
} from '../../../../../../shared/project/catalog/hidden-projects'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  effectiveExternalWorktreeVisibility,
  isLegacyRepoForExternalWorktreeVisibility
} from '../../../../../../shared/worktree/visibility/external-worktree-visibility'
import type { ImportedWorktreesCardCandidate } from '../../../../../../shared/sidebar-list/row-types'

/** A filter naming only hidden projects selects nothing listed, so notices ignore it as rows do. */
export function getExternalWorktreeNoticeFilterRepoIds(
  filterRepoIds: readonly string[],
  repos: readonly Repo[]
): readonly string[] {
  return filterRepoIds.length === 0
    ? filterRepoIds
    : withoutHiddenFilterRepoIds(filterRepoIds, indexHiddenProjects(repos, LOCAL_EXECUTION_HOST_ID))
}

export function buildImportedWorktreesCardCandidates(args: {
  repos: readonly Repo[]
  visibleWorktrees?: readonly Worktree[]
  detectedWorktreesByRepo: Readonly<Record<string, DetectedWorktreeListResult | undefined>>
  filterRepoIds?: readonly string[]
  forceVisibleRepoIds?: ReadonlySet<string>
  settings?: Pick<GlobalSettings, 'worktreeVisibilityDefaults'> | null
  visibilityDefaultsByHost?: Partial<Record<ExecutionHostId, WorktreeVisibilityDefaults | null>>
}): Map<string, ImportedWorktreesCardCandidate> {
  const visibleRepoIds = args.visibleWorktrees
    ? new Set(
        args.visibleWorktrees.map((worktree) =>
          getRepoHostIdentityForParts(
            worktree.repoId,
            getWorktreeExecutionHostId(worktree, undefined)
          )
        )
      )
    : null
  const filterRepoIds = args.filterRepoIds?.length ? new Set(args.filterRepoIds) : null
  const candidates = new Map<string, ImportedWorktreesCardCandidate>()
  for (const repo of args.repos) {
    const repoKey = getRepoHostIdentity(repo)
    if (filterRepoIds && !filterRepoIds.has(repo.id)) {
      continue
    }
    if (visibleRepoIds && !visibleRepoIds.has(repoKey)) {
      continue
    }
    // A hidden project draws nothing in the sidebar, notices included.
    if (!isGitRepoKind(repo) || isRepoHiddenFromProjects(repo)) {
      continue
    }
    if (typeof repo.externalWorktreeVisibilityPromptDismissedAt === 'number') {
      continue
    }
    const visibility = effectiveExternalWorktreeVisibility(
      repo,
      isLegacyRepoForExternalWorktreeVisibility(repo),
      getRepoOwnerWorktreeVisibilityDefaults(
        repo,
        args.settings,
        args.visibilityDefaultsByHost ?? {}
      )
    )
    if (visibility !== 'hide' && !args.forceVisibleRepoIds?.has(repoKey)) {
      continue
    }
    const hiddenWorktrees = getHiddenImportedWorktrees(
      detectedWorktreesForNotice(args.detectedWorktreesByRepo[repo.id], repo)
    )
    if (hiddenWorktrees.length > 0) {
      candidates.set(repoKey, { repo, hiddenWorktrees })
    }
  }
  return candidates
}
