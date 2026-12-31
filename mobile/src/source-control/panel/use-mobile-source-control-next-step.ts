import { useCallback, useMemo, useState } from 'react'
import { projectPRCheckOwner } from '#shared/github/checks/complete-pr-check-owner'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { presentPrMerge } from '../review/pull-request/actions/pr-actions-state'
import { useMobilePrActions } from '../review/pull-request/actions/use-mobile-pr-actions'
import type { PrActionBusyKey } from '../review/pull-request/actions/pr-actions-engine'
import { prActionSlices, type PrSlice } from '../review/pull-request/mobile-pr-queries'
import {
  useMobilePrAiTriage,
  type PrAiTriageKey
} from '../review/agent-launch/use-mobile-pr-ai-triage'
import {
  buildPrFixChecksPrompt,
  buildResolveConflictsPrompt as buildReviewConflictsPrompt
} from '../review/agent-launch/pr-ai-triage-prompt'
import {
  prSidebarResourceKey,
  type PrSidebarState
} from '../review/pull-request/mobile-pr-sidebar-state'
import { buildResolveConflictsPrompt } from '#shared/source-control/recovery/source-control-conflict-prompts'
import { resolveGitHubPRMergeMethods } from '#shared/github/pull-requests/merge/pull-request-merge-methods'
import type { GitHubPRMergeMethod } from '#shared/github/pull-requests/pull-request-types'
import { resolveSourceControlCommitAreaPrimaryActionDecision } from '#shared/source-control/decisions/source-control-primary-action-decision'
import { resolveSourceControlNextStep } from '#shared/source-control/decisions/source-control-next-step-decision'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { MOBILE_COMPLETE_MERGE_ACTION_ID } from '../conflicts/mobile-source-control-conflict-actions'
import {
  buildMobileSourceControlDecisionInputs,
  type MobileSourceControlPrimaryAction,
  type MobileSourceControlReviewInputs
} from '../workflows/mobile-source-control-primary-action'
import { buildNextStepReviewInput, buildMobileNextStepBar } from './mobile-source-control-next-step'
import { useMobileSourceControlAgentName } from './use-mobile-source-control-agent-name'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import { gitErrorNextStep } from '../changes/git-error-description'

type Params = {
  hostId: string
  worktreeId: string
  state: MobileSourceControlState
  primaryAction: MobileSourceControlPrimaryAction
  review: MobileSourceControlReviewInputs
  prState: PrSidebarState
  /** False on hosts without PR support; the bar then stops at Create PR. */
  reviewsSupported: boolean
  /** Re-reads the parts of the PR a write changed; a failed read keeps the shown PR. */
  rereadPr: (slices: readonly PrSlice[]) => Promise<void>
  /** Kept through status unloads, unlike the status's own branch. */
  prBranch: string | null
  headSha: string | null
  /** The Changes body shows git workflow failures; elsewhere the bar has to. */
  showWorkflowErrors: boolean
  /** Opens the PR tab's Merge sheet, which picks the method, instead of confirming the default. */
  onMerge?: () => void
}

export type MobileMergeConfirm = {
  title: string
  message: string
  confirmLabel: string
  onConfirm: () => void
  onCancel: () => void
}

export function useMobileSourceControlNextStep({
  hostId,
  worktreeId,
  state,
  primaryAction,
  review,
  prState,
  reviewsSupported,
  rereadPr,
  prBranch,
  headSha,
  showWorkflowErrors,
  onMerge
}: Params) {
  const t = useMobileTranslation()
  const { client, connState, status, createPrAction, primaryActionArgs, busyAction } = state
  const { heldUpstreamStatus } = state
  const readyPr = prState.kind === 'ready' ? prState.data : null
  const provider = readyPr?.provider ?? 'github'
  const prNumber = readyPr?.pr.number ?? 0
  const prRepo = readyPr?.pr.prRepo ?? null
  const gitlabProject = readyPr?.gitlabProject ?? null
  const rereadAfterAction = useCallback(
    (action: PrActionBusyKey) => rereadPr(prActionSlices(action)),
    [rereadPr]
  )
  const actions = useMobilePrActions({
    hostId,
    provider,
    client,
    connState,
    worktreeId,
    prNumber,
    headSha,
    prRepo,
    gitlabProject,
    checks: readyPr?.checks,
    gitlabReviewers: readyPr?.gitlabReviewers,
    refetch: rereadAfterAction
  })
  const { hostCapabilities, statusPending, statusReadable } = useHostProtocolGates()
  const triage = useMobilePrAiTriage({
    client,
    connState,
    worktreeId,
    workspaceLabel: state.worktreeLabel,
    hostCapabilities,
    hostStatusPending: statusPending,
    hostStatusReadable: statusReadable,
    branch: prBranch,
    prResource: readyPr ? prSidebarResourceKey(readyPr.pr, provider, gitlabProject) : null
  })
  // The confirm keeps the head it opened on, so a push read while it is up is not merged unseen.
  const [mergeIntent, setMergeIntent] = useState<{
    method: GitHubPRMergeMethod
    headSha: string | null
  } | null>(null)

  // Merge and auto-merge apply optimistically, so read the PR through the actions engine.
  const pr = useMemo(
    () =>
      readyPr
        ? projectPRCheckOwner(readyPr.pr, {
            ...readyPr.pr,
            state: actions.resolveState(readyPr.pr.state),
            autoMergeEnabled: actions.resolveAutoMerge(readyPr.pr.autoMergeEnabled ?? false)
          })
        : null,
    [actions, readyPr]
  )

  const { step, reviewAbsent } = useMemo(() => {
    const reviewInput = buildNextStepReviewInput({
      provider,
      pr,
      checks: readyPr?.checks ?? null,
      prStateKind: prState.kind,
      reviewsSupported
    })
    const next = resolveSourceControlNextStep({
      local: resolveSourceControlCommitAreaPrimaryActionDecision(
        buildMobileSourceControlDecisionInputs({ ...primaryActionArgs, heldUpstreamStatus, review })
      ),
      conflictOperation: status?.conflictOperation,
      hasUnresolvedConflicts: primaryActionArgs.hasUnresolvedConflicts,
      hasChangesToCommit:
        primaryActionArgs.stagedCount > 0 || primaryActionArgs.stageablePaths.length > 0,
      reviewCreation: createPrAction.eligible
        ? createPrAction.pushFirst
          ? 'push_and_create'
          : 'create'
        : 'unavailable',
      review: reviewInput
    })
    return { step: next, reviewAbsent: reviewInput.kind === 'none' }
  }, [
    createPrAction.eligible,
    createPrAction.pushFirst,
    heldUpstreamStatus,
    pr,
    prState.kind,
    primaryActionArgs,
    provider,
    readyPr,
    review,
    reviewsSupported,
    status?.conflictOperation
  ])

  const agentActionId =
    step.kind === 'resolve_conflicts'
      ? 'resolveConflicts'
      : step.kind === 'fix_checks'
        ? 'fixChecks'
        : null
  const agentName = useMobileSourceControlAgentName({
    client,
    connState,
    worktreeId,
    hostCapabilities,
    actionId: agentActionId
  })

  const resolveConflicts = useCallback(
    (scope: 'local' | 'review') => {
      void triage.launch('resolve-conflicts', () => {
        if (scope === 'review' && readyPr) {
          return buildReviewConflictsPrompt({
            prNumber: readyPr.pr.number,
            provider,
            baseRef: readyPr.pr.conflictSummary?.baseRef ?? readyPr.pr.baseRefName ?? null,
            baseRemote: readyPr.pr.conflictSummary?.baseRemote,
            files: readyPr.pr.conflictSummary?.files ?? [],
            worktreeId
          })
        }
        return buildResolveConflictsPrompt({
          conflictOperation: status?.conflictOperation ?? 'unknown',
          entries: (status?.entries ?? []).filter((entry) => entry.conflictStatus === 'unresolved'),
          worktreePath: splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? null
        })
      })
    },
    [provider, readyPr, status, triage, worktreeId]
  )

  const view = useMemo(
    () =>
      buildMobileNextStepBar({
        step,
        primaryAction,
        createPrAction,
        provider,
        pr,
        prDetails: readyPr?.details ?? null,
        checks: readyPr?.checks ?? null,
        createBlocked:
          status?.head !== '(initial)' &&
          reviewAbsent &&
          createPrAction.visible &&
          Boolean(createPrAction.hint),
        agentName,
        t,
        busy: {
          completingMerge: busyAction === MOBILE_COMPLETE_MERGE_ACTION_ID,
          agentLaunch: triage.isBusy('fix-checks') || triage.isBusy('resolve-conflicts'),
          agentUnavailable: triage.availability !== 'available',
          merge: actions.isBusy({ kind: 'merge' }),
          autoMerge: actions.isBusy({ kind: 'autoMerge' }),
          ioBusy: busyAction !== null,
          prMutationsBlocked: actions.blocked !== null
        },
        handlers: {
          completeMerge: () => void state.completeMerge(),
          resolveConflicts,
          fixChecks: () => {
            if (readyPr) {
              void triage.launch('fix-checks', () =>
                buildPrFixChecksPrompt({
                  client,
                  worktreeId,
                  provider,
                  gitlabProject,
                  pr: readyPr.pr,
                  checks: readyPr.checks
                })
              )
            }
          },
          merge: onMerge
            ? () => onMerge()
            : (method) => setMergeIntent({ method, headSha: readyPr?.pr.headSha ?? null }),
          setAutoMerge: (enabled) =>
            actions.setAutoMerge(
              enabled,
              pr
                ? resolveGitHubPRMergeMethods(pr.mergeMethodSettings ?? null).defaultMethod
                : undefined
            )
        }
      }),
    [
      actions,
      agentName,
      busyAction,
      client,
      createPrAction,
      gitlabProject,
      onMerge,
      pr,
      primaryAction,
      provider,
      readyPr,
      resolveConflicts,
      reviewAbsent,
      state,
      step,
      t,
      triage,
      worktreeId
    ]
  )

  const triageKey: PrAiTriageKey | null =
    step.kind === 'fix_checks'
      ? 'fix-checks'
      : step.kind === 'resolve_conflicts'
        ? 'resolve-conflicts'
        : null
  // The bar's agent button is the only one on either tab, so its launch notice shows under it.
  const agentNotice = triageKey
    ? { ...triage.noticeFor(triageKey), availability: triage.availability }
    : null
  const workflowError = showWorkflowErrors
    ? state.actionError
      ? (gitErrorNextStep(state.actionError, t) ?? state.actionError)
      : (state.commitFailureRecovery?.error ?? null)
    : null
  const notice = actions.blocked ?? actions.error ?? workflowError

  const mergeConfirm: MobileMergeConfirm | null =
    mergeIntent && pr
      ? {
          title:
            provider === 'gitlab'
              ? t('pullRequest.prActionsSection.mergeMrConfirmTitle', 'Merge merge request?')
              : t('pullRequest.prActionsSection.mergeConfirmTitle', 'Merge pull request?'),
          message: presentPrMerge(pr, mergeIntent.method, t, provider).confirmMessage,
          confirmLabel: t('pullRequest.prActionsSection.mergeButton', 'Merge'),
          onConfirm: () => {
            setMergeIntent(null)
            actions.merge(mergeIntent.method, mergeIntent.headSha)
          },
          onCancel: () => setMergeIntent(null)
        }
      : null

  return {
    view,
    notice,
    agentNotice,
    mergeConfirm,
    triage,
    actions
  }
}
