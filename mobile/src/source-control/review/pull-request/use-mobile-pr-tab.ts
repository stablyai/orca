import { useCallback, useRef, useState } from 'react'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { HostConnectionInputs } from '../../../transport/connection/client-context-connection-metrics'
import {
  isPrSidebarDetailsPlaceholder,
  prSidebarResourceKey,
  type PrSidebarData,
  type PrSidebarProvider,
  type PrSidebarState
} from './mobile-pr-sidebar-state'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type { PrSidebarLoadOptions } from './use-mobile-pr-sidebar-controller'
import { prActionSlices, type PrQueryScope, type PrSlice } from './mobile-pr-queries'
import type { PrActionBusyKey } from './actions/pr-actions-engine'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../../git/git-status-reply-schema'
import { useMobilePrActions, type MobilePrActions } from './actions/use-mobile-pr-actions'
import { useMobilePrCommentActions } from './comments/use-mobile-pr-comment-actions'
import { useMobilePrTextAction } from './actions/use-mobile-pr-text-action'
import { useMobilePrAiTriage, type MobilePrAiTriage } from '../agent-launch/use-mobile-pr-ai-triage'
import { usePRBotAuthorOverrides } from './comments/use-pr-bot-author-overrides'
import { useHostProtocolGates } from '../../../components/host-connection/host-protocol-gates-context'
import { useMobilePrPolling, type PrTabLive } from './use-mobile-pr-polling'
import { useCreatedPr } from './use-created-pr'
import { usePrTabPlace } from './use-pr-tab-place'
import { unlinkMobileHostedReview } from '../creation/mobile-pr-link'
import { translate } from '../../../i18n/mobile-i18n'
import { usePrCheckRunDetails } from './checks/use-pr-check-run-details'
import {
  useSelectedScope,
  usePrTabRequests,
  type PrTabConfirm,
  type PrTabScope
} from './pr-tab-requests'

export type PrTabScreen = 'checks' | 'comments' | 'files'

type Input = {
  hostId: string
  provider?: PrSidebarProvider
  state: PrSidebarState
  /** The reads behind `state`, which writes patch and polling keeps fresh. */
  queries: PrQueryScope | null
  refetch: (options?: PrSidebarLoadOptions) => Promise<void>
  /** Re-reads the parts of the PR a write changed; a failed read keeps the shown PR. */
  rereadSlices: (slices: readonly PrSlice[]) => Promise<void>
  /** What is on screen, so the PR keeps itself fresh only while someone is looking. */
  live?: PrTabLive
  client: RpcClient | null
  connState: ConnectionState
  /** The screen header's own verdict inputs, so a sheet's no-data wait reads as the header does. */
  hostConnection: HostConnectionInputs
  worktreeId: string
  gitBranch: string | null
  gitStatus: MobileGitStatusResult | null
  headSha: string | null
  /** Named when an AI button's agent starts; the branch stands in when absent. */
  workspaceLabel: string | null
  /** The hub bar's PR actions and agent launcher, so the bar and this tab share one in-flight state. */
  shared?: { actions: MobilePrActions; triage: MobilePrAiTriage }
  /** Pushes Checks or Comments; the hub's pager owns the motion. */
  onOpenScreen: (screen: PrTabScreen) => void
  /** Bounds the branch's own commits when the host cannot report a merge base. */
  commitsAhead?: number | null
  /** A Create PR that has to commit first uses the Changes composer's message. */
  readCommitMessage?: () => string
  /** Runs before Create starts, e.g. to cancel a composer message still generating. */
  beforeCreate?: () => void
  /** Brings the tab into view as a PR is created, while the Create sheet still covers it. */
  onShowCreated?: () => void
  /** Every finished Create, failed ones too, since the run may have committed before failing. */
  onCreateSettled?: (settled: MobilePrCreateSettled) => void
}

export type MobilePrCreateSettled = { created: MobilePrCreated | null; committed: boolean }

type MobilePrCreated = {
  url: string
  warning: string | null
  /** One was already open, so none was made. */
  existing: boolean
  provider: string
  committed: boolean
}

// One owner for the PR tab's mutations, sheets and openers, so the hub bar and the tab body drive the same state.
export function useMobilePrTab(input: Input) {
  const {
    hostId,
    queries,
    refetch,
    rereadSlices,
    client,
    connState,
    worktreeId,
    gitBranch,
    onOpenScreen
  } = input
  const branchScope = useSelectedScope({ client, worktreeId, branch: gitBranch, resource: null })
  const { state, showCreated } = useCreatedPr(input, branchScope)
  const launchWorkspaceLabel = input.workspaceLabel || gitBranch
  const provider: PrSidebarProvider =
    state.kind === 'ready'
      ? (state.data.provider ?? input.provider ?? 'github')
      : (input.provider ?? 'github')
  const prNumber = state.kind === 'ready' ? state.data.pr.number : 0
  // Keep stable PRInfo.prRepo identity; cloning owner/repo thrashes mutation/comment/title hooks.
  const prRepo = state.kind === 'ready' ? (state.data.pr.prRepo ?? null) : null
  const gitlabProject = state.kind === 'ready' ? (state.data.gitlabProject ?? null) : null
  const readyChecks = state.kind === 'ready' ? state.data.checks : undefined
  const gitlabReviewers = state.kind === 'ready' ? (state.data.gitlabReviewers ?? null) : null
  // The complete PR resource, not its number: fork #N and upstream #N are different owners of every cache and sheet.
  const prScope = useSelectedScope({
    client,
    worktreeId,
    branch: gitBranch,
    resource:
      state.kind === 'ready' ? prSidebarResourceKey(state.data.pr, provider, gitlabProject) : null
  })
  const { keptPlace, keepPlace } = usePrTabPlace(prScope)
  const requests = usePrTabRequests(prScope, branchScope)
  const { setSheet } = requests
  // Every attempted action re-reads what it changed; the write's own outcome stays the only feedback.
  const rereadAfterAction = useCallback(
    (action: PrActionBusyKey) => rereadSlices(prActionSlices(action)),
    [rereadSlices]
  )
  const prHeadSha = state.kind === 'ready' ? state.data.pr.headSha : undefined
  const ownActions = useMobilePrActions({
    hostId,
    provider,
    client,
    connState,
    worktreeId,
    prNumber,
    prHeadSha,
    prRepo,
    gitlabProject,
    checks: readyChecks,
    gitlabReviewers,
    refetch: rereadAfterAction
  })
  const commentActions = useMobilePrCommentActions({
    provider,
    hostId,
    client,
    connState,
    worktreeId,
    prNumber,
    prRepo,
    gitlabProject,
    queries
  })
  const textAction = useMobilePrTextAction({
    provider,
    hostId,
    client,
    connState,
    worktreeId,
    prNumber,
    prRepo,
    gitlabProject,
    queries
  })
  const clearTextError = textAction.clearError
  const { polling } = useMobilePrPolling({
    queries,
    state,
    live: input.live ?? false,
    connected: connState === 'connected',
    hasPendingCommentWrites: commentActions.hasPendingWrites
  })
  const { hostCapabilities, statusPending, statusReadable } = useHostProtocolGates()
  const ownTriage = useMobilePrAiTriage({
    client,
    connState,
    worktreeId,
    workspaceLabel: launchWorkspaceLabel,
    hostCapabilities,
    hostStatusPending: statusPending,
    hostStatusReadable: statusReadable,
    branch: gitBranch,
    prResource: prScope.resource
  })
  const actions = input.shared?.actions ?? ownActions
  const triage = input.shared?.triage ?? ownTriage
  // Key overrides on PR payload so every refetch refreshes them instead of keeping a session-long snapshot.
  const botAuthorOverrides = usePRBotAuthorOverrides(
    client,
    connState,
    state.kind === 'ready' ? state.data.details : null
  )

  const detailsOwner: PrTabScope = prScope
  const { checkDetails, ensureCheckDetail } = usePrCheckRunDetails({
    owner: detailsOwner,
    provider,
    client,
    worktreeId,
    prRepo,
    gitlabProject
  })

  const afterSheetCloseRef = useRef<(() => void) | null>(null)
  // A running Create holds its sheet up (the drawer refuses dismissal), so the run's result has somewhere to land.
  const [creatingPr, setCreatingPr] = useState(false)
  const [unlinking, setUnlinking] = useState(false)
  // An unlink failure belongs to the PR it was for, and the next menu action replaces it.
  const [unlinkFailure, setUnlinkFailure] = useState<{
    owner: PrTabScope
    message: string
  } | null>(null)
  const unlinkError = unlinkFailure?.owner === detailsOwner ? unlinkFailure.message : null
  const { setConfirm, takeConfirm } = requests
  const openConfirm = useCallback(
    (next: PrTabConfirm | null) => {
      setUnlinkFailure(null)
      setConfirm(next)
    },
    [setConfirm]
  )

  const unlink = useCallback(async (): Promise<void> => {
    if (!client || unlinking || prNumber === 0) {
      return
    }
    setUnlinking(true)
    setUnlinkFailure(null)
    try {
      const outcome = await unlinkMobileHostedReview(client, worktreeId, provider, prNumber)
      if (outcome.ok) {
        void refetch()
      } else {
        setUnlinkFailure({ owner: detailsOwner, message: outcome.error })
      }
    } catch (err) {
      setUnlinkFailure({
        owner: detailsOwner,
        message:
          err instanceof Error
            ? err.message
            : translate(
                'pullRequest.prActionsSection.unlinkFailed',
                'Failed to unlink pull request.'
              )
      })
    } finally {
      setUnlinking(false)
    }
  }, [client, detailsOwner, prNumber, provider, refetch, unlinking, worktreeId])

  return {
    ...input,
    state,
    provider,
    keptPlace,
    keepPlace,
    showCreated,
    workspaceLabel: launchWorkspaceLabel,
    actions,
    commentActions,
    textAction,
    triage,
    botAuthorOverrides,
    sheet: requests.sheet,
    sheetRequest: requests.sheetRequest,
    ownsSheet: requests.ownsSheet,
    sheetInScope: requests.inScope,
    closeSheet: useCallback(() => setSheet(null), [setSheet]),
    closeSheetIf: requests.closeSheetIf,
    closeSheetThen: useCallback(
      (next: () => void) => {
        if (!requests.hasSheet()) {
          next()
          return
        }
        afterSheetCloseRef.current = next
        setSheet(null)
      },
      [requests.hasSheet, setSheet]
    ),
    polling,
    creatingPr,
    setCreatingPr,
    checkDetails,
    ensureCheckDetail,
    onSheetAfterClose: useCallback(() => {
      requests.retireDepartedSheet()
      const next = afterSheetCloseRef.current
      afterSheetCloseRef.current = null
      next?.()
    }, [requests.retireDepartedSheet]),
    openMergeSheet: useCallback(() => setSheet('merge'), [setSheet]),
    openReviewersSheet: useCallback(() => setSheet('reviewers'), [setSheet]),
    openCreatePrSheet: useCallback(() => setSheet('createPr'), [setSheet]),
    openLinkPrSheet: useCallback(() => setSheet('linkPr'), [setSheet]),
    openEditTitleSheet: useCallback(() => {
      clearTextError()
      setSheet('editTitle')
    }, [clearTextError, setSheet]),
    openEditDescriptionSheet: useCallback(() => {
      clearTextError()
      setSheet('editDescription')
    }, [clearTextError, setSheet]),
    openChecksScreen: useCallback(() => onOpenScreen('checks'), [onOpenScreen]),
    openCommentsScreen: useCallback(() => onOpenScreen('comments'), [onOpenScreen]),
    openFilesScreen: useCallback(() => onOpenScreen('files'), [onOpenScreen]),
    confirm: requests.confirm,
    setConfirm: openConfirm,
    // A confirmation whose PR departed closes without acting; a current one acts on the PR it opened for.
    runConfirm: useCallback(() => {
      const kind = takeConfirm()
      if (kind === 'unlink') {
        void unlink()
      } else if (kind) {
        actions.updateState(kind === 'close' ? 'closed' : 'open')
      }
    }, [actions, takeConfirm, unlink]),
    unlink,
    unlinking,
    unlinkError
  }
}

export type MobilePrTab = ReturnType<typeof useMobilePrTab>

export function readyPrData(tab: Pick<MobilePrTab, 'state'>): PrSidebarData | null {
  return tab.state.kind === 'ready' ? tab.state.data : null
}

/** Details that loaded; null while loading and for the failure placeholder. */
export function livePrDetails(details: GitHubWorkItemDetails | null): GitHubWorkItemDetails | null {
  return details && !isPrSidebarDetailsPlaceholder(details) ? details : null
}
