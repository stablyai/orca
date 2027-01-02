import { translate } from '../../../i18n/mobile-i18n'
import { requestMobileCommitMessage } from '../../commits/mobile-commit-message-ai'
import { getStageablePaths } from '../../changes/mobile-git-status'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../../git/git-status-reply-schema'
import { getMobilePrEligibilityReadiness } from './mobile-open-pr-prefill'
import { resolveMobileHostedReviewPrefill as resolveMobilePrPrefill } from './mobile-hosted-review-service'
import type { MobileHostedReviewPrefill as MobilePrPrefill } from './mobile-hosted-review-service'
import {
  isBehindOnlyUpstream,
  displayedPushLease,
  shouldForcePushWithLeaseForUpstream
} from '#shared/git/remotes/git-upstream-status'
import {
  commitMobileHostedReviewStagedChanges,
  fastForwardMobileHostedReviewBranch,
  mobileHostedReviewBranchStillMatches,
  readMobileHostedReviewGitStatus,
  stageAllMobileHostedReviewChanges,
  stageMobileHostedReviewPaths
} from './mobile-hosted-review-git-preparation'
import {
  applyMobileHostedReviewRemotePrerequisite,
  unconfirmedForcePush
} from './mobile-hosted-review-remote-prerequisite'
import { isSameForcePush } from '../../workflows/use-force-push-confirm'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'

export type MobileHostedReviewCreateIntentProgress =
  | 'fast_forwarding'
  | 'staging'
  | 'generating_commit_message'
  | 'committing'
  | 'publishing'
  | 'pushing'
  | 'force_pushing'
  | 'creating_review'

type MobileHostedReviewCreateIntentFailure = {
  ok: false
  error: string
  committed?: boolean
  status?: MobileGitStatusResult | null
  commitMessage?: string
  /** Nothing was pushed: ask, then run again with `forcePushConfirmed` and this `status`. */
  needsForcePush?: true
}

type MobileHostedReviewCreateIntentOutcome =
  | {
      ok: true
      prefill: MobilePrPrefill
      status: MobileGitStatusResult | null
      committed: boolean
    }
  | MobileHostedReviewCreateIntentFailure

type PrepareInput = {
  branch: string
  title: string
  /** The base the user picked; eligibility judges the branch against it. */
  base?: string
  status: MobileGitStatusResult | null
  forcePushConfirmed?: boolean
  commitMessage?: string
  // The live composer text, so a message typed during generation is not overwritten.
  readCommitMessage?: () => string
  onProgress?: (progress: MobileHostedReviewCreateIntentProgress) => void
}

function hasUnresolvedConflicts(status: MobileGitStatusResult | null): boolean {
  return status?.entries.some((entry) => entry.conflictStatus === 'unresolved') === true
}

async function resolvePrefillFromStatus(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  input: Pick<PrepareInput, 'branch' | 'title' | 'base'>,
  status: MobileGitStatusResult | null
): Promise<MobilePrPrefill> {
  return resolveMobilePrPrefill(client, worktreeId, {
    branch: input.branch,
    title: input.title,
    ...(input.base ? { base: input.base } : {}),
    ...getMobilePrEligibilityReadiness(status),
    // Submitting Create PR is a user act.
    wakeWslDistro: true
  })
}

async function ensureLocalChangesCommitted(
  client: RpcClient,
  worktreeId: string,
  input: PrepareInput,
  currentStatus: MobileGitStatusResult | null
): Promise<
  | { ok: true; status: MobileGitStatusResult | null; committed: boolean }
  | MobileHostedReviewCreateIntentFailure
> {
  if ((currentStatus?.entries.length ?? 0) === 0) {
    return { ok: true, status: currentStatus, committed: false }
  }
  if (hasUnresolvedConflicts(currentStatus)) {
    return {
      ok: false,
      error: translate(
        'sourceControl.hostedReviewCreateIntent.resolveConflicts',
        'Resolve conflicts before creating a pull request.'
      ),
      committed: false,
      status: currentStatus
    }
  }

  const stagePaths = getStageablePaths(currentStatus?.entries ?? [])
  // A capped listing cannot name every change, so the host stages what it sees.
  const isListingCapped = currentStatus?.didHitLimit === true
  if (stagePaths.length > 0 || isListingCapped) {
    input.onProgress?.('staging')
    const staged = isListingCapped
      ? await stageAllMobileHostedReviewChanges(client, worktreeId)
      : await stageMobileHostedReviewPaths(client, worktreeId, stagePaths)
    if (!staged.ok) {
      return staged
    }
    const stagedStatus = await readMobileHostedReviewGitStatus(client, worktreeId)
    if (!stagedStatus.ok) {
      return {
        ok: false,
        error: stagedStatus.error,
        committed: false,
        status: currentStatus
      }
    }
    currentStatus = stagedStatus.status
    if (!mobileHostedReviewBranchStillMatches(input.branch, currentStatus)) {
      return {
        ok: false,
        error: translate(
          'sourceControl.hostedReviewCreateIntent.branchChanged',
          'Branch changed while preparing the pull request.'
        ),
        committed: false,
        status: currentStatus
      }
    }
  }

  const hasStagedChanges = currentStatus?.entries.some((entry) => entry.area === 'staged') === true
  if (!hasStagedChanges) {
    return {
      ok: false,
      error: translate(
        'sourceControl.hostedReviewCreateIntent.resolveOrStageChanges',
        'Resolve or stage changes before creating a pull request.'
      ),
      committed: false,
      status: currentStatus
    }
  }

  let message = input.commitMessage?.trim() ?? ''
  if (!message) {
    input.onProgress?.('generating_commit_message')
    const generated = await requestMobileCommitMessage(client, worktreeId)
    if (!generated.success) {
      return {
        ok: false,
        error: translate(
          'sourceControl.hostedReviewCreateIntent.generateMessageFailed',
          'Could not generate a commit message. Add one in Source Control, then retry.'
        ),
        committed: false,
        status: currentStatus
      }
    }
    // The paired desktop may switch branches while the AI generates a message.
    const generatedStatus = await readMobileHostedReviewGitStatus(client, worktreeId)
    if (!generatedStatus.ok) {
      return {
        ok: false,
        error: generatedStatus.error,
        committed: false,
        status: currentStatus
      }
    }
    currentStatus = generatedStatus.status
    if (!mobileHostedReviewBranchStillMatches(input.branch, currentStatus)) {
      return {
        ok: false,
        error: translate(
          'sourceControl.hostedReviewCreateIntent.branchChanged',
          'Branch changed while preparing the pull request.'
        ),
        committed: false,
        status: currentStatus
      }
    }
    if (input.readCommitMessage?.().trim()) {
      return {
        ok: false,
        error: translate(
          'sourceControl.hostedReviewCreateIntent.reviewCommitMessage',
          'Review the commit message, then retry Create PR.'
        ),
        committed: false,
        status: currentStatus
      }
    }
    message = generated.message
  }

  input.onProgress?.('committing')
  const committed = await commitMobileHostedReviewStagedChanges(client, worktreeId, message)
  if (!committed.ok && committed.unconfirmed) {
    // Neither committed nor refused, so it offers no Fix and leaves the stage alone.
    return { ok: false, error: committed.error, status: currentStatus }
  }
  if (!committed.ok) {
    // Hooks may rewrite files during a failed commit; restage them so a retry commits what they wrote.
    // Best effort: the commit failure, not this recovery, is what the caller reports.
    const failedStatus = await readMobileHostedReviewGitStatus(client, worktreeId).catch(() => null)
    if (
      failedStatus?.ok &&
      mobileHostedReviewBranchStillMatches(input.branch, failedStatus.status)
    ) {
      const restagePaths = getStageablePaths(failedStatus.status?.entries ?? [])
      if (restagePaths.length > 0) {
        await stageMobileHostedReviewPaths(client, worktreeId, restagePaths).catch(() => null)
      }
    }
    return { ...committed, committed: false, status: currentStatus, commitMessage: message }
  }
  const committedStatus = await readMobileHostedReviewGitStatus(client, worktreeId)
  if (!committedStatus.ok) {
    return {
      ok: false,
      error: committedStatus.error,
      committed: true,
      status: currentStatus
    }
  }
  currentStatus = committedStatus.status
  if (!mobileHostedReviewBranchStillMatches(input.branch, currentStatus)) {
    return {
      ok: false,
      error: translate(
        'sourceControl.hostedReviewCreateIntent.branchChanged',
        'Branch changed while preparing the pull request.'
      ),
      committed: true,
      status: currentStatus
    }
  }
  return { ok: true, status: currentStatus, committed: true }
}

export async function prepareMobileHostedReviewCreateIntent(
  client: RpcClient,
  worktreeId: string,
  input: PrepareInput
): Promise<MobileHostedReviewCreateIntentOutcome> {
  const initialStatus = await readMobileHostedReviewGitStatus(client, worktreeId, true)
  let currentStatus = initialStatus.ok ? initialStatus.status : input.status
  if (
    !initialStatus.ok ||
    !currentStatus ||
    !mobileHostedReviewBranchStillMatches(input.branch, currentStatus)
  ) {
    return {
      ok: false,
      error: initialStatus.ok
        ? translate(
            'sourceControl.hostedReviewCreateIntent.branchChanged',
            'Branch changed while preparing the pull request.'
          )
        : initialStatus.error,
      status: currentStatus
    }
  }

  const isForcePushConfirmed = () =>
    input.forcePushConfirmed === true && isSameForcePush(input.status, currentStatus)
  // ForcePushQuestion only asks to commit when the displayed listing has entries.
  const confirmedPushOnly = input.forcePushConfirmed === true && input.status?.entries.length === 0
  if (
    confirmedPushOnly &&
    (currentStatus.readError !== undefined ||
      (currentStatus.didHitLimit === true && currentStatus.entries.length === 0))
  ) {
    return {
      ok: false,
      error: translate(
        'sourceControl.hostedReviewGitPreparation.refreshFailed',
        'Unable to refresh source control'
      ),
      status: currentStatus
    }
  }

  const needsForcePush = shouldForcePushWithLeaseForUpstream(currentStatus.upstreamStatus)
  if (needsForcePush && currentStatus.upstreamStatus?.orcaRebasedUpstream) {
    const { error } = unconfirmedForcePush(currentStatus)
    return { ok: false, error, status: currentStatus }
  }
  const newLocalChanges = confirmedPushOnly && currentStatus.entries.length > 0
  if (newLocalChanges && !needsForcePush) {
    return {
      ok: false,
      error: translate(
        'sourceControl.hostedReviewCreateIntent.branchChanged',
        'Branch changed while preparing the pull request.'
      ),
      status: currentStatus
    }
  }
  // Asked before the commit, so Cancel leaves the changes uncommitted.
  if (needsForcePush && (newLocalChanges || !isForcePushConfirmed())) {
    return { ...unconfirmedForcePush(currentStatus), status: currentStatus }
  }

  // Like desktop, catch up a behind-only branch first so the new commit does not diverge it.
  if (isBehindOnlyUpstream(currentStatus.upstreamStatus)) {
    const wasCapped = currentStatus.didHitLimit === true
    const listed = new Set(currentStatus.entries.flatMap(({ path, oldPath }) => [path, oldPath]))
    input.onProgress?.('fast_forwarding')
    const updated = await fastForwardMobileHostedReviewBranch(client, worktreeId)
    if (!updated.ok) {
      return { ok: false, error: updated.error, status: currentStatus }
    }
    const updatedStatus = await readMobileHostedReviewGitStatus(client, worktreeId)
    if (!updatedStatus.ok) {
      return { ok: false, error: updatedStatus.error, status: currentStatus }
    }
    const after = updatedStatus.status
    // The update can expose files the user never saw, such as ones a changed `.gitignore` had hidden.
    if (
      !after ||
      !mobileHostedReviewBranchStillMatches(input.branch, after) ||
      wasCapped ||
      after.didHitLimit === true ||
      after.readError !== undefined ||
      after.entries.some(
        ({ path, oldPath }) => !listed.has(path) || (oldPath !== undefined && !listed.has(oldPath))
      )
    ) {
      return {
        ok: false,
        error: translate(
          'sourceControl.hostedReviewCreateIntent.branchChanged',
          'Branch changed while preparing the pull request.'
        ),
        committed: false,
        status: after
      }
    }
    currentStatus = after
  }

  const committed = await ensureLocalChangesCommitted(client, worktreeId, input, currentStatus)
  if (!committed.ok) {
    return committed
  }
  currentStatus = committed.status

  let prefill = await resolvePrefillFromStatus(client, worktreeId, input, currentStatus)
  for (let attempts = 0; attempts < 2; attempts++) {
    const remote = await applyMobileHostedReviewRemotePrerequisite(client, worktreeId, prefill, {
      ...input,
      status: currentStatus,
      forcePushConfirmed: isForcePushConfirmed(),
      pushLease: displayedPushLease(input.status?.upstreamStatus)
    })
    if (!remote.ok) {
      return { ...remote, committed: committed.committed, status: currentStatus }
    }
    if (!remote.ran) {
      break
    }
    const refreshedStatus = await readMobileHostedReviewGitStatus(client, worktreeId)
    if (!refreshedStatus.ok) {
      return {
        ok: false,
        error: refreshedStatus.error,
        committed: committed.committed,
        status: currentStatus
      }
    }
    currentStatus = refreshedStatus.status
    if (!mobileHostedReviewBranchStillMatches(input.branch, currentStatus)) {
      return {
        ok: false,
        error: translate(
          'sourceControl.hostedReviewCreateIntent.branchChanged',
          'Branch changed while preparing the pull request.'
        ),
        committed: committed.committed,
        status: currentStatus
      }
    }
    prefill = await resolvePrefillFromStatus(client, worktreeId, input, currentStatus)
  }

  return { ok: true, prefill, status: currentStatus, committed: committed.committed }
}
