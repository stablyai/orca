import type { Translate } from '../../i18n/mobile-i18n'
import { getMobilePrimaryActionHint } from './mobile-source-control-actions'
import { getMobilePrimaryActionLabel } from './mobile-source-control-primary-action-label'
import { getMobileForcePushBlockedReason } from './mobile-source-control-review-copy'
import type {
  SourceControlPrimaryActionDecisionInputs,
  SourceControlCommitAreaPrimaryActionDecision,
  SourceControlRemoteOpKind
} from '#shared/source-control/decisions/source-control-primary-action-decision-types'
import { displayedPushLease } from '#shared/git/remotes/git-upstream-status'
import { resolveSourceControlCommitAreaPrimaryActionDecision } from '#shared/source-control/decisions/source-control-primary-action-decision'

import {
  hasResolvableHostedReviewPushTargetLink,
  resolveHostedReviewPushTargetForActions,
  resolveRenamedBranchPushTarget
} from '#shared/source-control/hosted-review/hosted-review-push-target'
import type { PRState } from '#shared/github/pull-requests/pull-request-types'
import type { GitPushTarget } from '#shared/worktree/types'
import type { PrSidebarState } from '../review/pull-request/mobile-pr-sidebar-state'
import type { MobileGitBranchCompareReply as MobileGitBranchCompareResult } from '../branches/git-compare-reply-schema'
import type {
  MobileGitStatusHostPayload as MobileGitStatusResult,
  MobileGitUpstreamStatus
} from '../git/git-status-reply-schema'

type GitStep = { method: string; params?: Record<string, unknown> }

type MobileSourceControlPrimaryActionKind = SourceControlCommitAreaPrimaryActionDecision['kind']
type MobileSourceControlPrimaryActionDecision = SourceControlCommitAreaPrimaryActionDecision
type MobileSourceControlRemoteOpKind = SourceControlRemoteOpKind

export type MobileSourceControlPrimaryAction = {
  kind: MobileSourceControlPrimaryActionKind
  label: string
  accessibilityLabel: string
  accessibilityHint: string
  disabled: boolean
  loading: boolean
  requiresForceWithLease?: boolean
  onPress: () => void
}

type MobileSourceControlPrimaryActionHandlers = {
  commit: () => Promise<boolean>
  stageAll: () => Promise<void>
  runActionSheetGitSequence: (actionId: string, steps: GitStep[]) => Promise<void>
  runActionSheetGitSync: (pushTarget?: GitPushTarget) => Promise<void>
}

// The branch's review as the PR panel loaded it; desktop's commit area reads the same facts.
export type MobileSourceControlReviewInputs = {
  provider?: 'github' | 'gitlab'
  prState: PRState | null
  isPRStateLoading: boolean
  reviewNumber: number | null
  pushTarget: GitPushTarget | null
  /** Set only for a PR found by branch: as on desktop, a linked one does not follow a rename. */
  foundHeadRefName?: string
}

const NO_REVIEW: MobileSourceControlReviewInputs = {
  prState: null,
  isPRStateLoading: false,
  reviewNumber: null,
  pushTarget: null
}

export function resolveMobileSourceControlReviewInputs(
  state: PrSidebarState
): MobileSourceControlReviewInputs {
  if (state.kind === 'ready') {
    return {
      provider: state.data.provider ?? 'github',
      prState: state.data.pr.state,
      isPRStateLoading: false,
      reviewNumber: state.data.pr.number,
      pushTarget: state.data.pushTarget,
      foundHeadRefName:
        state.data.linkedReviewNumber == null ? state.data.pr.headRefName : undefined
    }
  }
  return state.kind === 'loading' ? { ...NO_REVIEW, isPRStateLoading: true } : NO_REVIEW
}

export type MobileSourceControlPrimaryActionArgs = {
  status: MobileGitStatusResult | null
  /** Only the main button and the next-step bar pass this, to offer Force Push after a stopped Sync. */
  heldUpstreamStatus?: MobileGitUpstreamStatus
  /** The host has not yet confirmed that comparison for the status shown. */
  heldUpstreamPending?: boolean
  hasUnresolvedConflicts: boolean
  stageablePaths: readonly string[]
  stagedCount: number
  unstagedCount: number
  commitMessage: string
  busyAction: string | null
  branchCompareResult: MobileGitBranchCompareResult | null
  review?: MobileSourceControlReviewInputs
  handlers: MobileSourceControlPrimaryActionHandlers
}

/** A renamed branch's old remote name, sent with every remote step while the found PR uses it. */
export function resolveMobileRenamedBranchPushTarget({
  review,
  status,
  heldUpstreamStatus
}: Pick<MobileSourceControlPrimaryActionArgs, 'review' | 'status' | 'heldUpstreamStatus'>):
  | GitPushTarget
  | undefined {
  return review?.prState && !review.pushTarget
    ? resolveRenamedBranchPushTarget(
        { state: review.prState, headRefName: review.foundHeadRefName },
        heldUpstreamStatus ?? status?.upstreamStatus
      )
    : undefined
}

// The commit area's facts in desktop's decision shape; the primary action and the action sheet both read them.
export function buildMobileSourceControlDecisionInputs(
  args: Omit<MobileSourceControlPrimaryActionArgs, 'handlers'>
): SourceControlPrimaryActionDecisionInputs {
  const review = args.review ?? NO_REVIEW
  // Reviews with an explicit pushTarget use its status directly (server-targeted on current hosts) rather than same-repo link gating.
  const hasReviewLink =
    review.pushTarget === null &&
    hasResolvableHostedReviewPushTargetLink(
      review.provider === 'gitlab'
        ? { linkedGitLabMR: review.reviewNumber }
        : { linkedGitHubPR: review.reviewNumber }
    )
  const reviewTarget = resolveHostedReviewPushTargetForActions({
    hasHostedReviewLink: hasReviewLink,
    hasResolvableHostedReviewPushTargetLink: hasReviewLink,
    hostedReviewState: review.prState,
    isHostedReviewStateLoading: review.isPRStateLoading,
    pushTarget: resolveMobileRenamedBranchPushTarget(args),
    upstreamStatus: args.heldUpstreamStatus ?? args.status?.upstreamStatus,
    branchName: args.status?.branch?.replace(/^refs\/heads\//, '')
  })
  return {
    stagedCount: args.stagedCount,
    hasUnstagedChanges: args.unstagedCount > 0,
    hasStageableChanges: args.stageablePaths.length > 0,
    // Partial staging affects commit eligibility, not this area decision; avoid another entry scan.
    hasPartiallyStagedChanges: false,
    hasMessage: args.commitMessage.trim().length > 0,
    hasUnresolvedConflicts: args.hasUnresolvedConflicts,
    isCommitting: args.busyAction === 'commit',
    isRemoteOperationActive: isMobileRemoteOperationActive(args.busyAction),
    inFlightRemoteOpKind: getInFlightRemoteOpKind(args.busyAction),
    upstreamStatus: reviewTarget.upstreamStatusForActions,
    branchCommitsAhead: getMobileBranchCommitsAhead(args),
    hasCurrentBranch: Boolean(args.status?.branch),
    hasCommits: args.status?.head !== '(initial)',
    prState: reviewTarget.hostedReviewStateForActions,
    isPRStateLoading: review.isPRStateLoading,
    canPushLinkedReviewWithoutUpstream: reviewTarget.canUseHostedReviewPushTarget
  }
}

export function buildMobileSourceControlPrimaryAction(
  args: MobileSourceControlPrimaryActionArgs,
  t: Translate
): MobileSourceControlPrimaryAction {
  const decision = resolveSourceControlCommitAreaPrimaryActionDecision(
    buildMobileSourceControlDecisionInputs(args)
  )
  const ioBusy = args.busyAction !== null
  const forcePushBlockedReason = decision.requiresForceWithLease
    ? getMobileForcePushBlockedReason(args.review, t)
    : undefined
  const forcePushPending =
    decision.requiresForceWithLease === true && args.heldUpstreamPending === true
  const disabled =
    decision.disabled || ioBusy || forcePushPending || forcePushBlockedReason !== undefined

  return {
    kind: decision.kind,
    label: getMobilePrimaryActionLabel(decision, args.stagedCount, t),
    accessibilityLabel: getMobilePrimaryActionLabel(decision, args.stagedCount, t),
    accessibilityHint: forcePushBlockedReason ?? getMobilePrimaryActionHint(decision, t),
    disabled,
    loading: forcePushPending || isLoadingDecision(decision, args.busyAction),
    requiresForceWithLease: decision.requiresForceWithLease,
    onPress: () => {
      if (disabled) {
        return
      }
      void runMobilePrimaryAction(decision, args)
    }
  }
}

type MobileBranchRemoteAction = {
  /** What a press does, whatever its label says. */
  id: string
  label: string
  /** Sync both ways or send up (push, publish). */
  direction: 'up' | 'both'
  disabled: boolean
  loading: boolean
  run: () => Promise<void>
}

// The Commits list's Push: the branch's remote step from the same decision, with local changes set aside.
export function buildMobileBranchRemoteAction(
  args: MobileSourceControlPrimaryActionArgs,
  t: Translate
): MobileBranchRemoteAction | null {
  const decision = resolveSourceControlCommitAreaPrimaryActionDecision({
    ...buildMobileSourceControlDecisionInputs(args),
    stagedCount: 0,
    hasUnstagedChanges: false,
    hasStageableChanges: false,
    hasMessage: false
  })
  if (decision.kind !== 'push' && decision.kind !== 'publish' && decision.kind !== 'sync') {
    return null
  }
  const ioBusy = args.busyAction !== null
  const forcePushBlocked =
    decision.requiresForceWithLease === true &&
    getMobileForcePushBlockedReason(args.review, t) !== undefined
  return {
    id: decision.requiresForceWithLease ? 'force_push' : decision.kind,
    label: getMobilePrimaryActionLabel(decision, 0, t),
    direction: decision.kind === 'sync' ? 'both' : 'up',
    disabled: decision.disabled || ioBusy || forcePushBlocked,
    loading: isLoadingDecision(decision, args.busyAction),
    run: () => runMobilePrimaryAction(decision, args)
  }
}

function isMobileRemoteOperationActive(busyAction: string | null): boolean {
  return getInFlightRemoteOpKind(busyAction) !== null
}

function getInFlightRemoteOpKind(
  busyAction: string | null
): MobileSourceControlRemoteOpKind | null {
  switch (busyAction) {
    case 'push':
    case 'commit-push':
    case 'push-create-pr':
      return 'push'
    case 'force-push':
      return 'force_push'
    case 'pull':
      return 'pull'
    case 'sync':
    case 'commit-sync':
      return 'sync'
    case 'fetch':
      return 'fetch'
    case 'publish':
      return 'publish'
    case 'fast-forward':
      return 'fast_forward'
    case 'rebase':
      return 'rebase'
    default:
      return null
  }
}

export function getMobileBranchCommitsAhead(
  args: Pick<MobileSourceControlPrimaryActionArgs, 'branchCompareResult' | 'status'>
): number | undefined {
  const summary = args.branchCompareResult?.summary
  if (summary?.status === 'ready' && summary.commitsAhead !== undefined) {
    return summary.commitsAhead
  }
  const upstream = args.status?.upstreamStatus
  return upstream?.hasUpstream ? upstream.ahead : undefined
}

function isLoadingDecision(
  decision: MobileSourceControlPrimaryActionDecision,
  busyAction: string | null
): boolean {
  switch (decision.kind) {
    case 'commit':
      return busyAction === 'commit'
    case 'stage':
      return busyAction === 'stage-all'
    case 'push':
      return (
        busyAction === 'push' ||
        busyAction === 'force-push' ||
        busyAction === 'commit-push' ||
        busyAction === 'push-create-pr'
      )
    case 'pull':
      return busyAction === 'pull'
    case 'sync':
      return busyAction === 'sync' || busyAction === 'commit-sync'
    case 'publish':
      return busyAction === 'publish'
  }
}

async function runMobilePrimaryAction(
  decision: MobileSourceControlPrimaryActionDecision,
  { handlers, ...args }: MobileSourceControlPrimaryActionArgs
): Promise<void> {
  const pushTarget = resolveMobileRenamedBranchPushTarget(args)
  switch (decision.kind) {
    case 'commit':
      await handlers.commit()
      return
    case 'stage':
      await handlers.stageAll()
      return
    case 'push': {
      const params = {
        pushTarget,
        ...(decision.requiresForceWithLease
          ? {
              forceWithLease: true,
              pushLease: displayedPushLease(args.heldUpstreamStatus ?? args.status?.upstreamStatus)
            }
          : {})
      }
      await handlers.runActionSheetGitSequence(
        decision.requiresForceWithLease ? 'force-push' : 'push',
        [{ method: 'git.push', params }]
      )
      return
    }
    case 'pull':
      await handlers.runActionSheetGitSequence('pull', [
        { method: 'git.pull', params: { pushTarget } }
      ])
      return
    case 'sync':
      await handlers.runActionSheetGitSync(pushTarget)
      return
    case 'publish':
      await handlers.runActionSheetGitSequence('publish', [
        { method: 'git.push', params: { pushTarget, publish: true } }
      ])
      return
  }
}
