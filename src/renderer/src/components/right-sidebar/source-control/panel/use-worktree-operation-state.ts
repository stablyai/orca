import {
  useSourceControlState,
  useSourceControlStoreView,
  useSourceControlScope
} from './worktree-scope'
import { useCallback, useEffect } from 'react'
import { useStore } from 'zustand'
import { worktreeGitCopyHostId } from '@/lib/workspace/ownership/worktree-git-copy'
import {
  remoteActionErrorSettledByConflictOperation,
  remoteActionErrorSettledByUpstream
} from '../sync/remote-refresh'
import { getRuntimeGitHistory } from '@/runtime/source-control/git/runtime-git-status-client'
import { historyHoldsSentCommit, sentCommitIsDone } from '../commit/sent-commit'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import {
  clearLandedBranchSwitchError,
  getWorktreeOperationStore,
  writeWorktreeCommitDraft
} from './worktree-operation-store'

/** Bind the panel to its owner's operation record; admission reads `operationStore.getState()`. */
export function useSourceControlWorktreeOperationState({
  activeConnectionId,
  activeGitStatusHead,
  activeRepoTarget,
  activeWorktreeId,
  activeWorktreeInstanceId,
  branchName,
  conflictOperation,
  entries,
  remoteStatus,
  worktreePath
}: Pick<
  SourceControlWorktreeContext,
  | 'activeConnectionId'
  | 'activeGitStatusHead'
  | 'activeRepoTarget'
  | 'activeWorktreeId'
  | 'activeWorktreeInstanceId'
  | 'branchName'
  | 'conflictOperation'
  | 'entries'
  | 'remoteStatus'
  | 'worktreePath'
>) {
  const scope = useSourceControlScope()
  // A folder section names its host; only the active panel falls back to the selected copy.
  const selectedHostId = useSourceControlState((s) =>
    !scope && activeWorktreeId ? worktreeGitCopyHostId(s, activeWorktreeId) : null
  )
  const operationStore = getWorktreeOperationStore(
    activeWorktreeId,
    scope ? scope.executionHostId : selectedHostId,
    activeWorktreeInstanceId
  )
  const operationView = useSourceControlStoreView(operationStore)
  // Subscribe to boolean emptiness at the panel root so typing in the commit box does not re-render the full panel.
  const hasCommitMessage = useStore(operationView, (s) => s.draft.trim().length > 0)
  const commitErrorDraft = useStore(operationView, (s) => (s.commitError ? s.draft : ''))
  const commitError = useStore(operationView, (s) => s.commitError)
  const isCommitting = useStore(operationView, (s) => s.isCommitting)
  const isAbortingOperation = useStore(operationView, (s) => s.isAbortingOperation)
  const isContinuingRebase = useStore(operationView, (s) => s.isContinuingRebase)
  const rebaseAutoStash = useStore(operationView, (s) => s.rebaseAutoStash)
  const rebaseStop = useStore(operationView, (s) => s.rebaseStop)
  const rebaseStopInspectFailure = useStore(operationView, (s) => s.rebaseStopInspectFailure)
  const orcaRebase = useStore(operationView, (s) => s.orcaRebase)
  const remoteActionError = useStore(operationView, (s) => s.remoteActionError)
  const activeRemoteActionSequence = useStore(operationView, (s) =>
    s.remoteActionSequence > 0 ? s.remoteActionSequence : null
  )
  const isCreatingPr = useStore(operationView, (s) => s.isCreatingPr)
  const isCreatePrIntentInFlight = useStore(operationView, (s) => s.createPrIntentRun !== null)
  const createPrIntentNotice = useStore(operationView, (s) => s.createPrIntentNotice)

  const updateCommitDraft = useCallback(
    (update: string | ((draft: string) => string)): void =>
      writeWorktreeCommitDraft(operationStore, update),
    [operationStore]
  )
  const recordBranchSwitchOutcome = useCallback(
    (refresh?: () => Promise<void>): void => {
      clearLandedBranchSwitchError(operationStore)
      void refresh?.().catch(() => {})
    },
    [operationStore]
  )

  useEffect(() => {
    // Terminal conflict resolution must clear stale failure banners once status observes the operation ending.
    const { observedConflictOperation, remoteActionError } = operationStore.getState()
    operationStore.setState({
      observedConflictOperation: conflictOperation,
      // A stop reading belongs to one paused rebase; any operation change retires it.
      ...(observedConflictOperation !== conflictOperation
        ? { rebaseStop: null, rebaseStopInspectFailure: null }
        : {}),
      ...(remoteActionError &&
      remoteActionErrorSettledByConflictOperation(
        remoteActionError,
        observedConflictOperation,
        conflictOperation
      )
        ? { remoteActionError: null }
        : {})
    })
  }, [conflictOperation, operationStore])

  useEffect(() => {
    // A paused rebase detaches HEAD, so its counts say nothing about the branch.
    if (!remoteStatus || conflictOperation !== 'unknown') {
      return
    }
    const { observedUpstreamStatus, remoteActionError } = operationStore.getState()
    operationStore.setState({
      observedUpstreamStatus: remoteStatus,
      ...(remoteActionError &&
      remoteActionErrorSettledByUpstream(
        remoteActionError,
        observedUpstreamStatus,
        remoteStatus,
        branchName || null
      )
        ? { remoteActionError: null }
        : {})
    })
  }, [branchName, conflictOperation, operationStore, remoteStatus])

  useEffect(() => {
    const { sentCommit } = operationStore.getState()
    if (
      !commitError ||
      !sentCommit ||
      conflictOperation !== 'unknown' ||
      !sentCommitIsDone(sentCommit, activeGitStatusHead, entries)
    ) {
      return
    }
    operationStore.setState({ commitError: null })
    if (!activeRepoTarget || !activeWorktreeId || !worktreePath) {
      return
    }
    // The next commit must not reuse the message, but one that no commit holds is still unsent.
    getRuntimeGitHistory({
      target: activeRepoTarget,
      worktreeId: activeWorktreeId,
      worktreePath,
      connectionId: activeConnectionId ?? undefined
    }).then(
      ({ items }) => {
        if (historyHoldsSentCommit(items, sentCommit)) {
          writeWorktreeCommitDraft(operationStore, (draft) =>
            draft.trim() === sentCommit.message ? '' : draft
          )
        }
      },
      () => {}
    )
  }, [
    activeConnectionId,
    activeGitStatusHead,
    activeRepoTarget,
    activeWorktreeId,
    commitError,
    conflictOperation,
    entries,
    operationStore,
    worktreePath
  ])

  return {
    activeRemoteActionSequence,
    commitError,
    commitErrorDraft,
    hasCommitMessage,
    createPrIntentNotice,
    isAbortingOperation,
    isContinuingRebase,
    isCommitting,
    isCreatePrIntentInFlight,
    isCreatingPr,
    operationStore,
    operationView,
    recordBranchSwitchOutcome,
    rebaseAutoStash,
    rebaseStop,
    rebaseStopInspectFailure,
    orcaRebase,
    remoteActionError,
    updateCommitDraft
  }
}

export type SourceControlWorktreeOperationState = ReturnType<
  typeof useSourceControlWorktreeOperationState
>
