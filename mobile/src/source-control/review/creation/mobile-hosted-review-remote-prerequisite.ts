import { translate } from '../../../i18n/mobile-i18n'
import { resolveCreatePrIntentRemoteStep } from '#shared/source-control/decisions/source-control-create-review-intent'
import type { GitPushLease } from '#shared/worktree/types'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../../git/git-status-reply-schema'
import type { MobileHostedReviewCreateIntentProgress } from './mobile-hosted-review-create-intent'
import type { MobileHostedReviewPrefill as MobilePrPrefill } from './mobile-hosted-review-service'
import { localizedForcePushWithLease } from '../../workflows/mobile-source-control-count-copy'
import {
  fastForwardMobileHostedReviewBranch,
  pushMobileHostedReviewBranch
} from './mobile-hosted-review-git-preparation'
import { readBranchCompareOutcome } from '../../branches/mobile-branch-compare-outcome'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'

type RemotePrerequisiteInput = {
  status: MobileGitStatusResult | null
  /** The remote commit on screen when Create PR was tapped, before any commit here. */
  pushLease?: GitPushLease
  forcePushConfirmed?: boolean
  onProgress?: (progress: MobileHostedReviewCreateIntentProgress) => void
}

// Desktop publishes only a branch with commits beyond its base; read them only when that decides it.
async function readBranchCommitsAhead(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<number | undefined> {
  const compare = await readBranchCompareOutcome(client, worktreeId)
  return compare.kind === 'ready' && compare.result.summary.status === 'ready'
    ? compare.result.summary.commitsAhead
    : undefined
}

export function unconfirmedForcePush(status: MobileGitStatusResult | null): {
  ok: false
  error: string
  needsForcePush: true
} {
  return {
    ok: false,
    error: localizedForcePushWithLease(undefined, status?.upstreamStatus?.upstreamName),
    needsForcePush: true
  }
}

export async function applyMobileHostedReviewRemotePrerequisite(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  prefill: MobilePrPrefill,
  input: RemotePrerequisiteInput
): Promise<{ ok: true; ran: boolean } | { ok: false; error: string; needsForcePush?: true }> {
  const worktree = `id:${worktreeId}`
  const step = resolveCreatePrIntentRemoteStep({
    upstreamStatus: input.status?.upstreamStatus,
    hostedReviewCreation: prefill,
    branchCommitsAhead:
      prefill.blockedReason === 'no_upstream'
        ? await readBranchCommitsAhead(client, worktreeId)
        : undefined,
    hasCurrentBranch: Boolean(input.status?.branch)
  })
  let result
  switch (step) {
    case 'publish':
      input.onProgress?.('publishing')
      result = await pushMobileHostedReviewBranch(
        client,
        { worktree, publish: true },
        translate(
          'sourceControl.hostedReviewRemotePrerequisite.publishFailed',
          'Failed to publish branch'
        )
      )
      break
    case 'push':
      input.onProgress?.('pushing')
      result = await pushMobileHostedReviewBranch(
        client,
        { worktree },
        translate(
          'sourceControl.hostedReviewRemotePrerequisite.pushFailed',
          'Failed to push commits'
        )
      )
      break
    case 'force_push':
      if (!input.forcePushConfirmed) {
        return unconfirmedForcePush(input.status)
      }
      input.onProgress?.('force_pushing')
      result = await pushMobileHostedReviewBranch(
        client,
        { worktree, forceWithLease: true, pushLease: input.pushLease },
        translate(
          'sourceControl.hostedReviewRemotePrerequisite.forcePushFailed',
          'Failed to force push with lease'
        )
      )
      break
    case 'fast_forward':
      input.onProgress?.('fast_forwarding')
      result = await fastForwardMobileHostedReviewBranch(client, worktreeId)
      break
    case 'blocked':
    case 'none':
      return { ok: true, ran: false }
  }
  return result.ok ? { ok: true, ran: true } : result
}
