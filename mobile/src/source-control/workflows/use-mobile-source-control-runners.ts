import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { translate } from '../../i18n/mobile-i18n'
import { lostWriteText } from '../../query/offline-refusal'
import type { RouteHandoff } from '../../navigation/route-handoff'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { triggerError, triggerSelection, triggerSuccess } from '../../platform/haptics/haptics'
import { useMobileCommitMessageGeneration } from '../commits/use-mobile-commit-message-generation'
import { UnconfirmedCommitError } from '../commits/unconfirmed-commit'
import { useMobileSourceControlCommitRunners } from '../commits/use-mobile-source-control-commit-runners'
import type { RecoveredCommit, SentCommit } from '../commits/use-sent-commit'
import { useMobileSourceControlActionSheetRunners } from './use-mobile-source-control-action-sheet-runners'
import { useMobileLocalBranchesLoader } from './use-mobile-local-branches-loader'
import { useMobileStageAllRunner } from './use-mobile-stage-all-runner'
import { useMobileConflictRunners } from '../conflicts/use-mobile-conflict-runners'
import type { RuntimeGitLocalBranches } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { GitPushTarget } from '#shared/worktree/types'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../git/git-status-reply-schema'
import type { LoadStatusOptions } from '../changes/mobile-source-control-screen-state'
import { CHECKOUT_ACTION, isBranchWork } from '../changes/branch-work'
import type { StageableFile, StagingSide } from '../changes/staging-moves'
import type { StagingQueueHandle } from '../changes/use-staging-queue'
import { isMobileGitUnstageableEntry } from '../changes/mobile-git-status'
import type {
  MobileCommitFailureRecovery,
  RecordMobileCommitFailure
} from '../commits/mobile-commit-failure-recovery'
import type { SendMobileGitRequest } from '../git/mobile-git-request'
import { discardParams, runMobileGitSteps } from '../git/use-mobile-git-requests'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useForcePushConfirm, type GitStep } from './use-force-push-confirm'

type Params = {
  client: RpcClient | null
  hostId: string
  worktreeId: string
  status: MobileGitStatusResult | null
  commitMessage: string
  stagedEntries: MobileCommitFailureRecovery['stagedEntries']
  generatingMessage: boolean
  staging: StagingQueueHandle
  router: RouteHandoff
  sendGitRequest: SendMobileGitRequest
  sendCommitRequest: (message: string) => Promise<{ recovered: boolean }>
  recoverCommitRequest: (clientWriteId: string) => Promise<RecoveredCommit>
  unansweredCommit: SentCommit | null
  runGitSyncSteps: (pushTarget?: GitPushTarget) => Promise<void>
  loadStatus: (options?: LoadStatusOptions) => Promise<boolean>
  mountedRef: MutableRefObject<boolean>
  busyActionRef: MutableRefObject<string | null>
  setBusyAction: (next: string | null) => void
  /** `lostAction` is the action whose answer the connection took. */
  setActionError: (next: string | null, lostAction?: string) => void
  /** The last action's error, without the refused files' own. */
  setWorkflowError: (next: string | null) => void
  setCommitMessage: Dispatch<SetStateAction<string>>
  setGeneratingMessage: (next: boolean) => void
  setShowActionSheet: (next: boolean) => void
  setLocalBranches: (next: RuntimeGitLocalBranches | null) => void
  setLocalBranchesError: (next: string | null) => void
  setShowBranchPicker: (next: boolean) => void
  recordCommitFailure: RecordMobileCommitFailure
  onOpenHistory?: () => void
  /** Every Create PR entry opens the one Create PR sheet. */
  onCreatePr?: () => void
}

export function useMobileSourceControlRunners(params: Params) {
  const {
    client,
    hostId,
    worktreeId,
    status,
    commitMessage,
    stagedEntries,
    generatingMessage,
    staging,
    router,
    sendGitRequest,
    sendCommitRequest,
    recoverCommitRequest,
    unansweredCommit,
    runGitSyncSteps,
    loadStatus,
    mountedRef,
    busyActionRef,
    setBusyAction,
    setActionError,
    setWorkflowError,
    setCommitMessage,
    setGeneratingMessage,
    setShowActionSheet,
    setLocalBranches,
    setLocalBranchesError,
    setShowBranchPicker,
    recordCommitFailure,
    onOpenHistory,
    onCreatePr
  } = params

  const { move: moveInQueue, settled: stagingSettled } = staging
  const runGitWorkflow = useCallback(
    async (
      actionId: string,
      runner: () => Promise<void>,
      options?: { clearCommitMessage?: string; refreshOnError?: boolean }
    ) => {
      if (busyActionRef.current) {
        return false
      }
      busyActionRef.current = actionId
      setBusyAction(actionId)
      setActionError(null)
      recordCommitFailure(null)
      triggerSelection()
      try {
        // A commit takes the files just tapped; one Git refused stops it, with its own error showing.
        if (!(await stagingSettled())) {
          return false
        }
        await runner()
        // The commit landed, so its message must not come back, even when the screen has left.
        const committed = options?.clearCommitMessage
        if (committed !== undefined) {
          setCommitMessage((current) => (current.trim() === committed ? '' : current))
        }
        if (!mountedRef.current) {
          return false
        }
        await loadStatus({ force: true })
        if (mountedRef.current && isBranchWork(actionId)) {
          triggerSuccess()
        }
        return true
      } catch (err) {
        if (!mountedRef.current) {
          return false
        }
        triggerError()
        const text = translate('sourceControl.runners.actionFailed', 'Source control action failed')
        const lost = lostWriteText(err)
        setActionError(
          lost ?? (err instanceof Error ? err.message : text),
          lost === null ? undefined : actionId
        )
        if (options?.refreshOnError || err instanceof UnconfirmedCommitError) {
          // Keep the reason visible: a successful reload clears the action error by default.
          await loadStatus({
            force: true,
            clearActionErrorOnSuccess: false
          })
        }
        return false
      } finally {
        if (busyActionRef.current === actionId) {
          busyActionRef.current = null
          if (mountedRef.current) {
            setBusyAction(null)
          }
        }
      }
    },
    [
      busyActionRef,
      loadStatus,
      mountedRef,
      recordCommitFailure,
      setActionError,
      setBusyAction,
      setCommitMessage,
      stagingSettled
    ]
  )

  const runGitAction = useCallback(
    async (actionId: string, method: string, p: Record<string, unknown>) => {
      return await runGitWorkflow(actionId, async () => {
        await sendGitRequest(method, p)
      })
    },
    [runGitWorkflow, sendGitRequest]
  )

  const runGitSequence = useCallback(
    async (actionId: string, steps: GitStep[], options?: { clearCommitMessage?: string }) => {
      return await runGitWorkflow(actionId, () => runMobileGitSteps(sendGitRequest, steps), {
        ...options,
        refreshOnError: true
      })
    },
    [runGitWorkflow, sendGitRequest]
  )

  const runGitSync = useCallback(
    async (actionId: string, pushTarget?: GitPushTarget) =>
      // A stopped Sync has fetched and compared; the button then shows the step it named.
      await runGitWorkflow(actionId, () => runGitSyncSteps(pushTarget), { refreshOnError: true }),
    [runGitSyncSteps, runGitWorkflow]
  )

  const branch = status?.branch
  const moveFiles = useCallback(
    (files: readonly StageableFile[], to: StagingSide) => {
      if (busyActionRef.current) {
        return
      }
      setWorkflowError(null)
      recordCommitFailure(null)
      moveInQueue(files, to, branch)
    },
    [branch, busyActionRef, moveInQueue, recordCommitFailure, setWorkflowError]
  )

  const stageAll = useMobileStageAllRunner({ status, moveFiles, runGitWorkflow, sendGitRequest })

  const unstageAll = useCallback(
    () => moveFiles(status?.entries.filter(isMobileGitUnstageableEntry) ?? [], 'unstaged'),
    [moveFiles, status?.entries]
  )

  const { generateCommitMessage, cancelGenerateCommitMessage } = useMobileCommitMessageGeneration({
    client,
    worktreeId,
    generatingMessage,
    mountedRef,
    busyActionRef,
    stagingSettled,
    setGeneratingMessage,
    setCommitMessage,
    setActionError
  })

  const { commit, runCommitSequence, runCommitSyncSequence } = useMobileSourceControlCommitRunners({
    commitMessage,
    stagedEntries,
    sendGitRequest,
    sendCommitRequest,
    recoverCommitRequest,
    unansweredCommit,
    cancelGenerateCommitMessage,
    runGitSyncSteps,
    runGitWorkflow,
    loadStatus,
    mountedRef,
    busyActionRef,
    stagingSettled,
    setBusyAction,
    setActionError,
    setCommitMessage,
    recordCommitFailure
  })

  // pushFirst is kept for the action sheet's two rows; the sheet pushes first whenever it has to.
  const createPr = useCallback(
    (_pushFirst: boolean) => {
      setShowActionSheet(false)
      if (!status?.branch) {
        triggerError()
        setActionError(
          translate(
            'sourceControl.useMobileCreatePrRunner.branchRequired',
            'Check out a branch before creating a pull request.'
          )
        )
        return
      }
      onCreatePr?.()
    },
    [onCreatePr, setActionError, setShowActionSheet, status?.branch]
  )

  const loadLocalBranches = useMobileLocalBranchesLoader({
    client,
    mountedRef,
    sendGitRequest,
    setLocalBranches,
    setLocalBranchesError
  })

  const openBranchPicker = useCallback(() => {
    setShowActionSheet(false)
    setShowBranchPicker(true)
    loadLocalBranches()
  }, [loadLocalBranches, setShowActionSheet, setShowBranchPicker])

  const openHistory = useCallback(() => {
    setShowActionSheet(false)
    // History is a local hub segment; fallback navigation targets the hub directly to avoid a redirect hop.
    if (onOpenHistory) {
      onOpenHistory()
      return
    }
    if (hostId && worktreeId) {
      router.push({
        pathname: '/h/[hostId]/source-control/[worktreeId]',
        params: {
          hostId,
          worktreeId,
          tab: 'history',
          [BRIDGE_OPEN_INTENT_ROUTE_PARAM]: '1'
        }
      })
    }
  }, [hostId, onOpenHistory, router, setShowActionSheet, worktreeId])

  const checkoutBranch = useCallback(
    async (branch: string) => {
      setShowBranchPicker(false)
      // A host can report a switch that landed with files left behind; show the branch it is on.
      await runGitWorkflow(
        `${CHECKOUT_ACTION}${branch}`,
        async () => {
          await sendGitRequest('git.checkout', { branch })
        },
        { refreshOnError: true }
      )
    },
    [runGitWorkflow, sendGitRequest, setShowBranchPicker]
  )

  const { forcePushQuestion, confirmForcePush, answerForcePush } = useForcePushConfirm(
    status,
    useMobileTranslation()
  )

  const actionSheetRunners = useMobileSourceControlActionSheetRunners({
    client,
    sendGitRequest,
    runGitWorkflow,
    runGitSequence,
    runGitSync,
    commit,
    runCommitSequence,
    runCommitSyncSequence,
    confirmForcePush,
    setShowActionSheet
  })

  const conflictRunners = useMobileConflictRunners({ sendGitRequest, runGitAction, runGitWorkflow })

  return {
    discardFile: (path: string, shownHead: string | undefined) =>
      runGitWorkflow(
        `discard:${path}`,
        async () => {
          await sendGitRequest('git.discard', discardParams(path, shownHead))
        },
        { refreshOnError: true }
      ),
    moveFiles,
    stageAll,
    unstageAll,
    commit,
    generateCommitMessage,
    cancelGenerateCommitMessage,
    createPr,
    openBranchPicker,
    loadLocalBranches,
    openHistory,
    checkoutBranch,
    forcePushQuestion,
    answerForcePush,
    ...conflictRunners,
    ...actionSheetRunners
  }
}
