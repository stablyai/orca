import type { Translate } from '../../i18n/mobile-i18n'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { resolveGitHubPRMergeMethods } from '#shared/github/pull-requests/merge/pull-request-merge-methods'
import { getGitHubPRPrimaryReviewer } from '#shared/github/pull-requests/pr-reviewer-display'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import { isCompletePRCheckOwner } from '#shared/github/checks/complete-pr-check-owner'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import { summarizeProviderChecks } from '#shared/source-control/checks/provider-check-summary'
import { getBrokenChecks } from '#shared/source-control/checks/pr-checks-fix-prompt'
import type {
  SourceControlNextStep,
  SourceControlNextStepReview
} from '#shared/source-control/decisions/source-control-next-step-decision'
import type { PrSidebarState } from '../review/pull-request/mobile-pr-sidebar-state'
import { checkNeedsAction } from '../review/pull-request/checks/pr-checks-presentation'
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

type MobileNextStepReason = { lead?: string; text: string }

export type MobileNextStepBarView =
  | { kind: 'hidden' }
  | { kind: 'composer' }
  | {
      kind: 'button'
      /** What a press does and to which pull request, whatever its label says. */
      id: string
      label: string
      icon: MobileNextStepIcon
      tone: MobileNextStepTone
      disabled: boolean
      loading: boolean
      reason: MobileNextStepReason | null
      accessibilityHint?: string
      onPress: () => void
    }
  | { kind: 'auto_merge_on'; id: string; loading: boolean; disabled: boolean; onCancel: () => void }
  | { kind: 'merged'; baseRef: string | null }

type MobileNextStepHandlers = {
  completeMerge: () => void
  resolveConflicts: (scope: 'local' | 'review') => void
  fixChecks: () => void
  merge: (method: ReturnType<typeof resolveGitHubPRMergeMethods>['defaultMethod']) => void
  setAutoMerge: (enabled: boolean) => void
}

type BuildMobileNextStepBarArgs = {
  step: SourceControlNextStep
  primaryAction: MobileSourceControlPrimaryAction
  createPrAction: MobileCreatePrAction
  provider?: 'github' | 'gitlab'
  pr: PRInfo | null
  prDetails: GitHubWorkItemDetails | null
  checks: PRCheckDetail[] | null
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
        id: step.kind,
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
        id: `${step.kind}:${step.scope}:${args.pr?.number}`,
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
        id: `${step.kind}:${args.pr?.number}`,
        label: t('sourceControl.nextStep.fixWithAgent', 'Fix with {{agent}}', { agent }),
        icon: 'agent',
        disabled: busy.agentLaunch || busy.agentUnavailable,
        loading: busy.agentLaunch,
        reason: failingChecksReason(step.failedChecks, args.checks ?? [], t),
        onPress: handlers.fixChecks
      })
    case 'merge_when_ready':
      return button({
        id: `${step.kind}:${args.pr?.number}`,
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
        id: `${step.kind}:${args.pr?.number}`,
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
  id: string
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
    id: action.requiresForceWithLease ? 'force_push' : action.kind,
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
    id: pushFirst ? 'push_and_create_review' : 'create_review',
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
    id: ready ? `merge:${pr.number}:${method}` : 'merge_blocked',
    label: ready ? merge.label : t('sourceControl.nextStep.merge', 'Merge'),
    icon: 'merge',
    tone: 'merge',
    disabled: !ready || args.busy.merge || args.busy.prMutationsBlocked,
    loading: args.busy.merge,
    reason: !ready && merge.hint ? { text: merge.hint } : null,
    onPress: () => args.handlers.merge(method)
  })
}

// Fix covers cancelled checks too, but they did not fail.
function failingChecksReason(
  broken: number,
  checks: PRCheckDetail[],
  t: Translate
): MobileNextStepReason | null {
  const failing = broken - (summarizeProviderChecks(checks).cancelled ?? 0)
  if (failing === 0) {
    return null
  }
  return {
    lead: t('sourceControl.nextStep.cantMergeYet', 'Can’t merge yet:'),
    text:
      failing === 1
        ? t('sourceControl.nextStep.checksFailing_one', '{{count}} check failing', {
            count: failing
          })
        : t('sourceControl.nextStep.checksFailing_other', '{{count}} checks failing', {
            count: failing
          })
  }
}

function waitingReason(
  step: Extract<SourceControlNextStep, { kind: 'merge_when_ready' }>,
  args: BuildMobileNextStepBarArgs
): string {
  const { t, pr } = args
  const summary = pr && isCompletePRCheckOwner(pr) ? pr.checksSummary : undefined
  const count = summary?.pending ?? step.pendingChecks
  if (count > 0) {
    const needsAction = summary ? summary.actionRequired : args.checks?.some(checkNeedsAction)
    if (needsAction) {
      return t('pullRequest.checkStatus.actionRequired', 'Action required')
    }
    return count === 1
      ? t('sourceControl.nextStep.checksRunning_one', '{{count}} check still running', { count })
      : t('sourceControl.nextStep.checksRunning_other', '{{count}} checks still running', { count })
  }
  if (step.mergeState === 'review_required') {
    const reviewer = args.prDetails ? getGitHubPRPrimaryReviewer(args.prDetails.item) : null
    return reviewer
      ? t('sourceControl.nextStep.waitingOnReviewer', 'Waiting on review from {{login}}', {
          login: reviewer.login
        })
      : t('sourceControl.nextStep.waitingOnReview', 'Waiting on review')
  }
  return pr
    ? (presentPrMerge(
        pr,
        resolveGitHubPRMergeMethods(pr.mergeMethodSettings ?? null).defaultMethod,
        t,
        args.provider ?? 'github'
      ).hint ?? '')
    : ''
}
