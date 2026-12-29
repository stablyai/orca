import type { Translate } from '../../i18n/mobile-i18n'
import type { PRInfo } from '../../../../src/shared/github/pull-requests/pull-request-types'
import { resolveGitHubPRMergeMethods } from '../../../../src/shared/github/pull-requests/merge/pull-request-merge-methods'
import { getGitHubPRPrimaryReviewer } from '../../../../src/shared/github/pull-requests/pr-reviewer-display'
import type { GitHubWorkItemDetails } from '../../../../src/shared/github/work-items/work-item-types'
import type { PRCheckDetail } from '../../../../src/shared/github/checks/check-types'
import { summarizeProviderChecks } from '../../../../src/shared/source-control/checks/provider-check-summary'
import { getBrokenChecks } from '../../../../src/shared/source-control/checks/pr-checks-fix-prompt'
import type {
  SourceControlNextStep,
  SourceControlNextStepReview
} from '../../../../src/shared/source-control/decisions/source-control-next-step-decision'
import type { PrSidebarState } from '../review/pull-request/mobile-pr-sidebar-state'
import { presentPrMerge } from '../review/pull-request/actions/pr-actions-state'
import type { MobileCreatePrAction } from '../review/creation/mobile-create-pr-action'
import type { MobileSourceControlPrimaryAction } from '../workflows/mobile-source-control-primary-action'

// String keys keep native lucide imports out of this module.
export type MobileNextStepIcon =
  | 'push'
  | 'pull'
  | 'sync'
  | 'review'
  | 'agent'
  | 'merge'
  | 'complete'

export type MobileNextStepTone = 'primary' | 'secondary' | 'merge'

export type MobileNextStepReason = { lead?: string; text: string }

export type MobileNextStepBarView =
  | { kind: 'hidden' }
  | { kind: 'composer' }
  | {
      kind: 'button'
      label: string
      icon: MobileNextStepIcon
      tone: MobileNextStepTone
      disabled: boolean
      loading: boolean
      reason: MobileNextStepReason | null
      accessibilityHint?: string
      onPress: () => void
    }
  | { kind: 'auto_merge_on'; loading: boolean; disabled: boolean; onCancel: () => void }
  | { kind: 'merged'; baseRef: string | null }

export type MobileNextStepHandlers = {
  completeMerge: () => void
  resolveConflicts: (scope: 'local' | 'review') => void
  fixChecks: () => void
  merge: (method: ReturnType<typeof resolveGitHubPRMergeMethods>['defaultMethod']) => void
  setAutoMerge: (enabled: boolean) => void
}

export type BuildMobileNextStepBarArgs = {
  step: SourceControlNextStep
  primaryAction: MobileSourceControlPrimaryAction
  createPrAction: MobileCreatePrAction
  provider?: 'github' | 'gitlab'
  pr: PRInfo | null
  prDetails: GitHubWorkItemDetails | null
  checks: readonly PRCheckDetail[]
  /** No review exists and Create is blocked; say why instead of hiding the bar (e.g. GitLab sign-in). */
  createBlocked: boolean
  /** The agent the AI buttons launch; null names it "AI". */
  agentName: string | null
  t: Translate
  busy: {
    completingMerge: boolean
    agentLaunch: boolean
    /** The host can't launch agents from a phone yet; the notice says why. */
    agentUnavailable: boolean
    merge: boolean
    autoMerge: boolean
    ioBusy: boolean
    /** GitHub refused a PR mutation for good (e.g. no permission); retrying won't help. */
    prMutationsBlocked: boolean
  }
  handlers: MobileNextStepHandlers
}

export function buildNextStepReviewInput(args: {
  provider: 'github' | 'gitlab'
  pr: PRInfo | null
  checks: PRCheckDetail[] | null
  prStateKind: PrSidebarState['kind']
  reviewsSupported: boolean
}): SourceControlNextStepReview {
  if (args.pr) {
    const checks = args.checks ?? []
    const failedChecks = getBrokenChecks(checks).length
    const pendingChecks = summarizeProviderChecks(checks).pending
    return args.provider === 'gitlab'
      ? {
          kind: 'gitlab',
          review: {
            state: args.pr.state,
            status: args.pr.checksStatus,
            mergeable: args.pr.mergeable,
            mergeStateStatus: args.pr.mergeStateStatus
          },
          failedChecks,
          pendingChecks
        }
      : { kind: 'github', pr: args.pr, failedChecks, pendingChecks }
  }
  return args.reviewsSupported && (args.prStateKind === 'loading' || args.prStateKind === 'hidden')
    ? { kind: 'loading' }
    : { kind: 'none' }
}

export function buildMobileNextStepBar(args: BuildMobileNextStepBarArgs): MobileNextStepBarView {
  const { step, busy, handlers, t } = args
  const agent = args.agentName ?? t('sourceControl.nextStep.genericAgent', 'AI')
  switch (step.kind) {
    case 'none':
      return args.createBlocked
        ? createReviewButton(args.createPrAction, false, t)
        : { kind: 'hidden' }
    case 'commit':
      return { kind: 'composer' }
    case 'remote':
      return remoteButton(args.primaryAction)
    case 'complete_merge':
      return button({
        label: busy.completingMerge
          ? t('sourceControl.branchCard.completingMerge', 'Completing…')
          : t('sourceControl.branchCard.completeMerge', 'Complete merge'),
        icon: 'complete',
        disabled: busy.ioBusy,
        loading: busy.completingMerge,
        onPress: handlers.completeMerge
      })
    case 'resolve_conflicts':
      return button({
        label: t('sourceControl.nextStep.resolveWithAgent', 'Resolve with {{agent}}', {
          agent
        }),
        icon: 'agent',
        disabled: busy.agentLaunch || busy.agentUnavailable,
        loading: busy.agentLaunch,
        onPress: () => handlers.resolveConflicts(step.scope)
      })
    case 'create_review':
      return createReviewButton(args.createPrAction, step.pushFirst, t)
    case 'fix_checks':
      return button({
        label: t('sourceControl.nextStep.fixWithAgent', 'Fix with {{agent}}', { agent }),
        icon: 'agent',
        disabled: busy.agentLaunch || busy.agentUnavailable,
        loading: busy.agentLaunch,
        reason: {
          lead: t('sourceControl.nextStep.cantMergeYet', 'Can’t merge yet:'),
          text: fixChecksReason(step, args)
        },
        onPress: handlers.fixChecks
      })
    case 'merge_when_ready':
      return button({
        label: t('sourceControl.nextStep.mergeWhenReady', 'Merge when ready'),
        icon: 'merge',
        tone: 'secondary',
        disabled: busy.autoMerge || busy.prMutationsBlocked,
        loading: busy.autoMerge,
        reason: { text: waitingReason(step, args) },
        onPress: () => handlers.setAutoMerge(true)
      })
    case 'auto_merge_on':
      return {
        kind: 'auto_merge_on',
        loading: busy.autoMerge,
        disabled: busy.prMutationsBlocked,
        onCancel: () => handlers.setAutoMerge(false)
      }
    case 'merge':
    case 'merge_blocked':
      return mergeButton(args, step.kind === 'merge')
    case 'merged':
      return { kind: 'merged', baseRef: args.pr?.baseRefName || null }
  }
}

function button(view: {
  label: string
  icon: MobileNextStepIcon
  tone?: MobileNextStepTone
  disabled?: boolean
  loading?: boolean
  reason?: MobileNextStepReason | null
  accessibilityHint?: string
  onPress: () => void
}): MobileNextStepBarView {
  return {
    kind: 'button',
    tone: 'primary',
    disabled: false,
    loading: false,
    reason: null,
    ...view
  }
}

function remoteButton(action: MobileSourceControlPrimaryAction): MobileNextStepBarView {
  const icon: MobileNextStepIcon =
    action.kind === 'pull' ? 'pull' : action.kind === 'sync' ? 'sync' : 'push'
  return button({
    label: action.label,
    icon,
    disabled: action.disabled,
    loading: action.loading,
    // Say why a remote step can't run rather than showing a dead button.
    reason: action.disabled && !action.loading ? { text: action.accessibilityHint } : null,
    accessibilityHint: action.accessibilityHint,
    onPress: action.onPress
  })
}

function createReviewButton(
  action: MobileCreatePrAction,
  pushFirst: boolean,
  t: Translate
): MobileNextStepBarView {
  return button({
    label: pushFirst
      ? t('sourceControl.nextStep.pushAndCreateReview', 'Push & create {{review}}', {
          review: action.reviewLabel
        })
      : t('sourceControl.nextStep.createReview', 'Create {{review}}', {
          review: action.reviewLabel
        }),
    icon: 'review',
    disabled: action.disabled,
    loading: action.loading,
    reason: action.hint ? { text: action.hint } : null,
    onPress: action.onPress
  })
}

function mergeButton(args: BuildMobileNextStepBarArgs, ready: boolean): MobileNextStepBarView {
  const { pr, t, provider = 'github' } = args
  if (!pr) {
    return { kind: 'hidden' }
  }
  const method = resolveGitHubPRMergeMethods(pr.mergeMethodSettings ?? null).defaultMethod
  const merge = presentPrMerge(pr, method, t, provider)
  return button({
    label: ready ? merge.label : t('sourceControl.nextStep.merge', 'Merge'),
    icon: 'merge',
    tone: 'merge',
    disabled: !ready || args.busy.merge || args.busy.prMutationsBlocked,
    loading: args.busy.merge,
    reason: !ready && merge.hint ? { text: merge.hint } : null,
    onPress: () => args.handlers.merge(method)
  })
}

// Fix and rerun also take cancelled checks, but those did not fail.
function fixChecksReason(
  step: Extract<SourceControlNextStep, { kind: 'fix_checks' }>,
  { checks, t }: BuildMobileNextStepBarArgs
): string {
  const cancelled = summarizeProviderChecks(checks).cancelled ?? 0
  const failed = step.failedChecks - cancelled
  if (failed === 0) {
    return `${cancelled} ${t('pullRequest.checkStatus.cancelled', 'Cancelled')}`
  }
  return failed === 1
    ? t('sourceControl.nextStep.checksFailing_one', '{{count}} check failing', { count: failed })
    : t('sourceControl.nextStep.checksFailing_other', '{{count}} checks failing', {
        count: failed
      })
}

function waitingReason(
  step: Extract<SourceControlNextStep, { kind: 'merge_when_ready' }>,
  args: BuildMobileNextStepBarArgs
): string {
  const { t } = args
  if (step.pendingChecks > 0) {
    return step.pendingChecks === 1
      ? t('sourceControl.nextStep.checksRunning_one', '{{count}} check still running', {
          count: step.pendingChecks
        })
      : t('sourceControl.nextStep.checksRunning_other', '{{count}} checks still running', {
          count: step.pendingChecks
        })
  }
  if (step.mergeState === 'review_required') {
    const reviewer = args.prDetails ? getGitHubPRPrimaryReviewer(args.prDetails.item) : null
    return reviewer
      ? t('sourceControl.nextStep.waitingOnReviewer', 'Waiting on review from {{login}}', {
          login: reviewer.login
        })
      : t('sourceControl.nextStep.waitingOnReview', 'Waiting on review')
  }
  const pr = args.pr
  return pr
    ? (presentPrMerge(
        pr,
        resolveGitHubPRMergeMethods(pr.mergeMethodSettings ?? null).defaultMethod,
        t,
        args.provider ?? 'github'
      ).hint ?? '')
    : ''
}
