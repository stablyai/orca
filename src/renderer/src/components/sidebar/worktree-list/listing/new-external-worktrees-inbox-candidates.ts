import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '#shared/repository/repo-host-identity'
import { detectedWorktreesForNotice } from './external-worktree-notice-owner'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type {
  WorktreeVisibilityDefaults,
  Repo
} from '../../../../../../shared/repository/repo-types'
import { getRepoOwnerWorktreeVisibilityDefaults } from '../../../../store/slices/worktrees/listing/worktree-visibility-defaults-by-host'
import type { DetectedWorktreeListResult, Worktree } from '../../../../../../shared/worktree/types'
import {
  getNewExternalWorktreeInboxWorktrees,
  shouldOfferNewExternalWorktreeInbox
} from '../../../../../../shared/worktree/visibility/external-worktree-inbox'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import { isRepoHiddenFromProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import type { NewExternalWorktreesInboxCandidate } from '../../../../../../shared/sidebar-list/row-types'

export function buildNewExternalWorktreesInboxCandidates(args: {
  repos: readonly Repo[]
  allRepos: readonly Repo[]
  visibleWorktrees?: readonly Worktree[]
  detectedWorktreesByRepo: Readonly<Record<string, DetectedWorktreeListResult | undefined>>
  filterRepoIds?: readonly string[]
  settings?: Pick<GlobalSettings, 'worktreeVisibilityDefaults'> | null
  visibilityDefaultsByHost?: Partial<Record<ExecutionHostId, WorktreeVisibilityDefaults | null>>
}): Map<string, NewExternalWorktreesInboxCandidate> {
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
  const candidates = new Map<string, NewExternalWorktreesInboxCandidate>()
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
    const visibilityDefaults = getRepoOwnerWorktreeVisibilityDefaults(
      repo,
      args.settings,
      args.visibilityDefaultsByHost ?? {}
    )
    if (!shouldOfferNewExternalWorktreeInbox(repo, visibilityDefaults)) {
      continue
    }
    const inboxWorktrees = getNewExternalWorktreeInboxWorktrees(
      detectedWorktreesForNotice(args.detectedWorktreesByRepo[repo.id], repo, args.allRepos),
      repo,
      visibilityDefaults
    )
    if (inboxWorktrees.length > 0) {
      candidates.set(repoKey, { repo, inboxWorktrees })
    }
  }
  return candidates
}
