import { useEffect, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { appStoreActions } from '@/store/actions'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  deriveWorktreeCardPrDisplay,
  getWorktreeReviewCacheKeys
} from '../sidebar/workspace-card/review/worktree-card-pr-derivation'
import type { QuiboPipelineReview } from './quibo-pipeline-facts'

const POLL_MS = 60_000

export type QuiboTicketWorkspace = { worktree: Worktree; repo: Repo }

/** The pull request of each open ticket workspace, as the app's own review cache knows it. */
export function useQuiboPipelineReviews(
  workspaces: readonly QuiboTicketWorkspace[]
): ReadonlyMap<string, QuiboPipelineReview> {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const targets = useMemo(
    () =>
      workspaces.flatMap(({ worktree, repo }) => {
        const keys = getWorktreeReviewCacheKeys(worktree, repo, settings)
        return keys.branch ? [{ worktree, repo, ...keys }] : []
      }),
    [workspaces, settings]
  )
  const entries = useAppStoreFields(
    ['hostedReviewCache'],
    useShallow(({ hostedReviewCache }) =>
      targets.map((target) => hostedReviewCache[target.hostedReviewCacheKey])
    )
  )
  const pullRequests = useAppStoreFields(
    ['prCache'],
    useShallow(({ prCache }) => targets.map((target) => prCache?.[target.prCacheKey]))
  )

  useEffect(() => {
    // The store answers from its cache while that is fresh, and keeps the last review on failure.
    const read = (): void => {
      for (const { worktree, repo, branch } of targets) {
        void appStoreActions
          .fetchHostedReviewForBranch(repo.path, branch, {
            repoId: repo.id,
            repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
            currentHeadOid: worktree.head ?? null,
            linkedGitHubPR: worktree.linkedPR ?? null,
            linkedGitLabMR: worktree.linkedGitLabMR ?? null,
            linkedBitbucketPR: worktree.linkedBitbucketPR ?? null,
            linkedAzureDevOpsPR: worktree.linkedAzureDevOpsPR ?? null,
            linkedGiteaPR: worktree.linkedGiteaPR ?? null,
            admissionTier: 'background',
            background: true,
            staleWhileRevalidate: true
          })
          .catch(() => {})
      }
    }
    read()
    return installWindowVisibilityInterval({
      run: read,
      intervalMs: POLL_MS,
      slowWhileUnfocused: true
    })
  }, [targets])

  return useMemo(() => {
    const reviews = new Map<string, QuiboPipelineReview>()
    targets.forEach(({ worktree }, i) => {
      const { prDisplay } = deriveWorktreeCardPrDisplay(worktree, entries[i], pullRequests[i], t)
      if (prDisplay && prDisplay.provider !== 'unsupported') {
        reviews.set(worktree.id, prDisplay)
      }
    })
    return reviews
  }, [targets, entries, pullRequests, t])
}
