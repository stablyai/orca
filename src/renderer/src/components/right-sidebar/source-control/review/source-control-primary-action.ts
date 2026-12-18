import {
  resolveSourceControlDesktopCommitAreaPrimaryActionDecision,
  resolveSourceControlPrimaryActionDecision
} from '../../../../../../shared/source-control/decisions/source-control-primary-action-decision'
import type {
  DivergedTwinsNextStep,
  SourceControlPrimaryActionDecision
} from '../../../../../../shared/source-control/decisions/source-control-primary-action-decision-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import type { PrimaryAction, PrimaryActionInputs } from './source-control-primary-action-types'
import {
  localizedForcePushWithLease,
  localizedManualForcePush,
  localizedPullCount,
  localizedPushCount,
  localizedSyncCounts
} from '../panel/source-control-count-localized-copy'

// Shared code owns the state machine; this adapter preserves localized copy and renderer exports.

/** Keep action priority in the shared resolver; undefined upstream remains loading to avoid transient Publish labels on switches. */
export function resolvePrimaryAction(inputs: PrimaryActionInputs): PrimaryAction {
  return toRendererPrimaryAction(resolveSourceControlPrimaryActionDecision(inputs), inputs)
}

export function resolveCommitAreaPrimaryAction(
  inputs: PrimaryActionInputs,
  t?: Translate
): PrimaryAction {
  return toRendererPrimaryAction(
    resolveSourceControlDesktopCommitAreaPrimaryActionDecision(inputs),
    inputs,
    t
  )
}

function toRendererPrimaryAction(
  decision: SourceControlPrimaryActionDecision,
  inputs: PrimaryActionInputs,
  t?: Translate
): PrimaryAction {
  const waitingAction = resolveCrossWorktreeWaitingAction(inputs, decision.kind, t)
  if (waitingAction) {
    return waitingAction
  }
  return {
    kind: decision.kind,
    label: resolvePrimaryActionLabel(decision, inputs, t),
    title: resolvePrimaryActionTitle(decision, inputs, t),
    disabled: decision.disabled,
    ...(decision.requiresForceWithLease ? { requiresForceWithLease: true } : {})
  }
}

export function resolveCrossWorktreeWaitingAction(
  inputs: Pick<
    PrimaryActionInputs,
    'isCommitting' | 'isRemoteOperationActive' | 'isRemoteOperationInAnotherWorktree'
  >,
  kind: PrimaryAction['kind'],
  t: Translate = translate
): PrimaryAction | null {
  if (
    inputs.isRemoteOperationActive &&
    inputs.isRemoteOperationInAnotherWorktree &&
    !inputs.isCommitting
  ) {
    return {
      kind,
      label: t(
        'settings.sourceControl.gitOperationInAnotherWorkspace',
        'Git operation running elsewhere'
      ),
      title: t(
        'settings.sourceControl.remoteOperationInAnotherWorkspace',
        "Another workspace is running a Git operation, such as push, pull, or force push. Wait for it to finish before using this action, so the two operations don't overlap."
      ),
      disabled: true,
      isWaitingForRemoteOperation: true
    }
  }
  return null
}

function resolvePrimaryActionLabel(
  decision: SourceControlPrimaryActionDecision,
  inputs: PrimaryActionInputs,
  t: Translate = translate
): string {
  if (decision.labelIntent === 'force_push') {
    return t('auto.components.right.sidebar.source.control.primary.action.390abeab93', 'Force Push')
  }
  if (decision.labelIntent === 'create_pr') {
    const copy = localizedHostedReviewCopy(
      resolveSupportedHostedReviewCopyProvider(inputs.hostedReviewCreation?.provider),
      t
    )
    return t(
      'auto.components.right.sidebar.source.control.primary.action.e7ffa46946',
      'Create {{value0}}',
      { value0: copy.shortLabel }
    )
  }
  switch (decision.labelIntent) {
    case 'commit':
      return t('auto.components.right.sidebar.source.control.primary.action.ed93b4f14f', 'Commit')
    case 'stage':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.18a0fca877',
        'Stage All'
      )
    case 'push':
      return t('auto.components.right.sidebar.source.control.primary.action.95550cff15', 'Push')
    case 'pull':
      return t('auto.components.right.sidebar.source.control.primary.action.d64292a938', 'Pull')
    case 'sync':
      return t('auto.components.right.sidebar.source.control.primary.action.795f1509c5', 'Sync')
    case 'publish':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.7b4d02e6b8',
        'Publish Branch'
      )
    case 'create_pr_intent':
      return resolvePrimaryActionLabel({ ...decision, labelIntent: 'create_pr' }, inputs, t)
  }
}

function resolvePrimaryActionTitle(
  decision: SourceControlPrimaryActionDecision,
  inputs: PrimaryActionInputs,
  t: Translate = translate
): string {
  const copy = localizedHostedReviewCopy(
    resolveSupportedHostedReviewCopyProvider(inputs.hostedReviewCreation?.provider),
    t
  )
  switch (decision.titleIntent) {
    case 'commit_in_progress':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.16aee3a5c1',
        'Commit in progress…'
      )
    case 'force_push_in_progress':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.74fc171e99',
        'Force Push in progress…'
      )
    case 'action_in_progress':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.484f45c439',
        '{{value0}} in progress…',
        { value0: resolvePrimaryActionLabel(decision, inputs, t) }
      )
    case 'remote_operation_in_progress':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.6f7a8b9c0d',
        'Remote operation in progress…'
      )
    case 'remote_operation_blocks_commit':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.7f8a9b0c1d',
        'Remote operation in progress — try again once it finishes'
      )
    case 'resolve_conflicts_before_commit':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.a6457b46a7',
        'Resolve conflicts before committing'
      )
    case 'prepare_review':
      if (decision.disabled) {
        return t(
          'auto.components.right.sidebar.source.control.primary.action.d37e68f61d',
          'Preparing branch for review…'
        )
      }
      return t(
        'auto.components.right.sidebar.source.control.primary.action.c72e5e65d1',
        'Prepare this branch and create a {{value0}}',
        { value0: copy.reviewLabel }
      )
    case 'commit_staged_changes':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.ab41fb926b',
        'Commit staged changes'
      )
    case 'enter_commit_message':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.f01f16d77f',
        'Enter a commit message to commit'
      )
    case 'stage_all_changes':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.5a477d80cb',
        'Stage all changes'
      )
    case 'stage_file_to_commit':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.fa3bd4f40c',
        'Stage at least one file to commit'
      )
    case 'checkout_branch_before_publish':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.e61b0d7a3c',
        'Check out a branch before publishing commits.'
      )
    case 'checking_review_status':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.41d4bcf157',
        'Checking PR status…'
      )
    case 'review_already_merged':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.3d5dccef0b',
        'Nothing to commit. PR is already merged.'
      )
    case 'publish_branch':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.1884cf34af',
        'Publish this branch to origin'
      )
    case 'push_linked_review':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.1d47e850cf',
        'Push updates to the linked review branch'
      )
    case 'linked_review_target_unavailable':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.c39d0c75c3',
        'Linked review branch target is unavailable.'
      )
    case 'force_push_with_lease':
      return localizedForcePushWithLease(decision.count, decision.upstreamName)
    case 'force_push_replaces':
      return localizedManualForcePush(
        decision.ahead ?? 0,
        decision.behind ?? 0,
        decision.upstreamName
      )
    case 'sync_counts':
      return localizedSyncCounts(decision.ahead ?? 0, decision.behind ?? 0)
    case 'pull_count':
      return localizedPullCount(decision.count ?? 0)
    case 'pull_ff_only':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.pullFfOnly',
        'Your git pull is set to fast-forward only.'
      )
    case 'push_count':
      return localizedPushCount(decision.count ?? 0)
    case 'create_review':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.946a8a05ea',
        'Create a {{value0}} for this branch',
        { value0: copy.reviewLabel }
      )
    case 'nothing_to_commit_up_to_date':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.8f9a0b1c2d',
        'Nothing to commit. Branch is up to date.'
      )
    case 'nothing_to_commit':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.nothingToCommit',
        'Nothing to commit'
      )
    case 'checking_review_creation':
      return t(
        'auto.components.right.sidebar.source.control.primary.action.h3i4j5k607',
        'Checking whether this branch can create a {{value0}}…',
        { value0: copy.reviewLabel }
      )
  }
}

/** Next step for whitespace-twin divergence; the panel shows it under the action, Sync's stop reuses it. */
export function localizedDivergedTwinsNextStep(
  step: DivergedTwinsNextStep,
  upstreamName: string | undefined
): string {
  const upstream =
    upstreamName ??
    translate(
      'auto.components.right.sidebar.source.control.dropdown.items.remoteBranchFallback',
      'the remote branch'
    )
  if (step === 'ff_only') {
    return translate(
      'sourceControl.remoteError.divergedTwinsFfOnly',
      '{{upstream}} has another version of your commit. Merge it in a terminal, or Force Push to keep yours.',
      { upstream }
    )
  }
  return step === 'pull'
    ? translate(
        'sourceControl.remoteError.divergedTwinsPull',
        '{{upstream}} has another version of your commit. Pull to merge both, or Force Push to keep yours.',
        { upstream }
      )
    : translate(
        'sourceControl.remoteError.divergedTwinsForcePush',
        'Force Push to update {{upstream}} after rebasing.',
        { upstream }
      )
}
