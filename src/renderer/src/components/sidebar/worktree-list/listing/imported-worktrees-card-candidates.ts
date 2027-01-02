import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { detectedWorktreesForNotice } from './external-worktree-notice-owner'
import {
  createExternalWorktreeNoticeFilter,
  type ExternalWorktreeNoticeArgs
} from './external-worktree-notice-repos'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import { getRepoOwnerWorktreeVisibilityDefaults } from '@/store/slices/worktrees/listing/worktree-visibility-defaults-by-host'
import type { Repo } from '#shared/repository/repo-types'
import { getHiddenExternalWorktrees as getHiddenImportedWorktrees } from '#shared/worktree/visibility/external-worktree-inbox'
import {
  indexHiddenProjects,
  withoutHiddenFilterRepoIds
} from '#shared/project/catalog/hidden-projects'
import {
  effectiveExternalWorktreeVisibility,
  isLegacyRepoForExternalWorktreeVisibility
} from '#shared/worktree/visibility/external-worktree-visibility'
import type { ImportedWorktreesCardCandidate } from '#shared/sidebar-list/row-types'

/** A filter naming only hidden projects selects nothing listed, so notices ignore it as rows do. */
export function getExternalWorktreeNoticeFilterRepoIds(
  filterRepoIds: readonly string[],
  repos: readonly Repo[]
): readonly string[] {
  return filterRepoIds.length === 0
    ? filterRepoIds
    : withoutHiddenFilterRepoIds(filterRepoIds, indexHiddenProjects(repos, LOCAL_EXECUTION_HOST_ID))
}

export function buildImportedWorktreesCardCandidates(
  args: ExternalWorktreeNoticeArgs & { forceVisibleRepoIds?: ReadonlySet<string> }
): Map<string, ImportedWorktreesCardCandidate> {
  const mayShowNotice = createExternalWorktreeNoticeFilter(args)
  const candidates = new Map<string, ImportedWorktreesCardCandidate>()
  for (const repo of args.repos) {
    const repoKey = getRepoHostIdentity(repo)
    if (!mayShowNotice(repo, repoKey)) {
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
      detectedWorktreesForNotice(args.detectedWorktreesByRepo, repo, args.allRepos)
    )
    if (hiddenWorktrees.length > 0) {
      candidates.set(repoKey, { repo, hiddenWorktrees })
    }
  }
  return candidates
}
