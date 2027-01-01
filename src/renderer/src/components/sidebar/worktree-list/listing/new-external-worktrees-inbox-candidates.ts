import { detectedWorktreesForNotice } from './external-worktree-notice-owner'
import {
  listExternalWorktreeNoticeRepos,
  type ExternalWorktreeNoticeArgs
} from './external-worktree-notice-repos'
import {
  getNewExternalWorktreeInboxWorktrees,
  shouldOfferNewExternalWorktreeInbox
} from '#shared/worktree/visibility/external-worktree-inbox'
import type { NewExternalWorktreesInboxCandidate } from '#shared/sidebar-list/row-types'

export function buildNewExternalWorktreesInboxCandidates(
  args: ExternalWorktreeNoticeArgs
): Map<string, NewExternalWorktreesInboxCandidate> {
  const candidates = new Map<string, NewExternalWorktreesInboxCandidate>()
  for (const { repo, repoKey, visibilityDefaults } of listExternalWorktreeNoticeRepos(args)) {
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
