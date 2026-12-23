import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GhAccountBinding } from '../../../../../shared/github/accounts/account-binding'
import { toast } from 'sonner'
import {
  notifyWorkItemDetailsMutation,
  setPRFileViewedForRepo
} from '@/components/github/github-work-item-comment-mutations'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { GitHubItemDialogProjectOrigin } from './github-item-dialog-types'
import { claimPRViewedWrites, holdsViewed, sendPRViewedWrites } from './pr-viewed-writes'

/** Resolves true once GitHub holds `viewed` for every file this click had to write. */
export async function syncPRFilesViewedState(args: {
  canUseDetailsRepoContext: boolean
  effectiveRepoId?: string | null
  pullRequestId: string | undefined
  workItem: GitHubWorkItem | null
  detailsCacheKey: string | null
  repoPath: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin?: GitHubItemDialogProjectOrigin
  expectedGhAccount?: GhAccountBinding | null
  target?: RuntimeClientTarget
  paths: readonly string[]
  viewed: boolean
}): Promise<boolean> {
  const {
    canUseDetailsRepoContext,
    pullRequestId,
    workItem,
    detailsCacheKey,
    repoPath,
    sourceContext,
    projectOrigin,
    paths,
    viewed
  } = args
  if (!canUseDetailsRepoContext || !pullRequestId || !workItem || workItem.type !== 'pr') {
    toast.error(
      translate(
        'auto.components.GitHubItemDialog.c0253318d6',
        'Unable to sync viewed state for this pull request.'
      )
    )
    return false
  }
  const repo = {
    repoId: args.effectiveRepoId ?? workItem.repoId,
    repoPath: repoPath ?? '',
    sourceContext
  }
  const prRepo = resolvePullRequestRepo(workItem, projectOrigin)
  const claim = detailsCacheKey ? claimPRViewedWrites(detailsCacheKey, paths, viewed) : null
  if (!claim) {
    return false
  }
  const { wrote, hostError } = await sendPRViewedWrites(claim, (path, asked) =>
    setPRFileViewedForRepo({
      ...repo,
      prNumber: workItem.number,
      prRepo,
      expectedGhAccount: args.expectedGhAccount,
      target: args.target,
      pullRequestId,
      path,
      viewed: asked
    })
  )
  if (wrote) {
    // Why: once per click, since another window showing this PR reads it all again on each notice.
    notifyWorkItemDetailsMutation(
      { ...repo, type: 'pr', number: workItem.number },
      { local: false }
    )
  }
  const requests = Array.from(claim.requests.values())
  // Why `request.viewed`: a later click may have changed what this one asked for.
  const failed = requests.filter((request) => !holdsViewed(request, request.viewed)).length
  if (hostError instanceof Error) {
    toast.error(hostError.message)
  } else if (failed > 0 && requests.length > 1) {
    toast.error(
      translate(
        'github.viewed.syncFailed',
        'Failed to sync viewed state with GitHub for {{count}} files.',
        {
          count: failed,
          defaultValue_one: 'Failed to sync viewed state with GitHub for {{count}} file.'
        }
      )
    )
  } else if (failed > 0) {
    toast.error(
      translate(
        'auto.components.GitHubItemDialog.b7bf31b8de',
        'Failed to sync viewed state with GitHub.'
      )
    )
  }
  return requests.length > 0 && requests.every((request) => holdsViewed(request, viewed))
}
