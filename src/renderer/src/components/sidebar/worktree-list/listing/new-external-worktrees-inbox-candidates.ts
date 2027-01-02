import { detectedWorktreesForNotice } from './external-worktree-notice-owner'
import {
  createExternalWorktreeNoticeFilter,
  type ExternalWorktreeNoticeArgs
} from './external-worktree-notice-repos'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import { getRepoOwnerWorktreeVisibilityDefaults } from '@/store/slices/worktrees/listing/worktree-visibility-defaults-by-host'
import {
  getNewExternalWorktreeInboxWorktrees,
  shouldOfferNewExternalWorktreeInbox
} from '#shared/worktree/visibility/external-worktree-inbox'
import type { NewExternalWorktreesInboxCandidate } from '#shared/sidebar-list/row-types'

export function buildNewExternalWorktreesInboxCandidates(
  args: ExternalWorktreeNoticeArgs
): Map<string, NewExternalWorktreesInboxCandidate> {
  const mayShowNotice = createExternalWorktreeNoticeFilter(args)
  const candidates = new Map<string, NewExternalWorktreesInboxCandidate>()
  for (const repo of args.repos) {
    const repoKey = getRepoHostIdentity(repo)
    if (!mayShowNotice(repo, repoKey)) {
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
      detectedWorktreesForNotice(args.detectedWorktreesByRepo, repo, args.allRepos),
      repo,
      visibilityDefaults
    )
    if (inboxWorktrees.length > 0) {
      candidates.set(repoKey, { repo, inboxWorktrees })
    }
  }
  return candidates
}
