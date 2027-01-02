import {
  useCallback,
  useEffect,
  useEffectEvent,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type { GitPushTarget } from '#shared/worktree/types'
import { translate } from '../../i18n/mobile-i18n'
import { isOfflineRefusal, lostWriteText } from '../../query/offline-refusal'
import { triggerError, triggerSelection } from '../../platform/haptics/haptics'
import type { LoadStatusOptions } from '../changes/mobile-source-control-screen-state'
import { UnconfirmedCommitError } from './unconfirmed-commit'
import { matchesSentCommitMessage, type RecoveredCommit, type SentCommit } from './use-sent-commit'
import type {
  MobileCommitFailureRecovery,
  RecordMobileCommitFailure
} from './mobile-commit-failure-recovery'
import type { SendMobileGitRequest } from '../git/mobile-git-request'
import { runMobileGitSteps } from '../git/use-mobile-git-requests'

type GitStep = { method: string; params?: Record<string, unknown> }
type RunGitWorkflow = (
  actionId: string,
  runner: () => Promise<void>,
  // The committed message; the field is cleared only while it still holds that text.
  options?: { clearCommitMessage?: string }
) => Promise<boolean>

type Params = {
  commitMessage: string
  stagedEntries: MobileCommitFailureRecovery['stagedEntries']
  sendGitRequest: SendMobileGitRequest
  sendCommitRequest: (message: string) => Promise<{ recovered: boolean }>
  recoverCommitRequest: (clientWriteId: string) => Promise<RecoveredCommit>
  /** Sent before the app or this screen was closed; null while the computer is away. */
  unansweredCommit: SentCommit | null
  cancelGenerateCommitMessage: () => void
  runGitSyncSteps: (pushTarget?: GitPushTarget) => Promise<void>
  runGitWorkflow: RunGitWorkflow
  loadStatus: (options?: LoadStatusOptions) => Promise<boolean>
  mountedRef: MutableRefObject<boolean>
  busyActionRef: MutableRefObject<string | null>
  /** Waits for files just staged; false when Git refused one. */
  stagingSettled: () => Promise<boolean>
  setBusyAction: (next: string | null) => void
  setActionError: (next: string | null, lostAction?: string) => void
  setCommitMessage: Dispatch<SetStateAction<string>>
  recordCommitFailure: RecordMobileCommitFailure
}

export function useMobileSourceControlCommitRunners(params: Params) {
  const {
    commitMessage,
    stagedEntries,
    sendGitRequest,
    sendCommitRequest: sendCommitRequestOnly,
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
  } = params
  // Cancel generation before committing so its late reply cannot refill the cleared message box.
  const sendCommitRequest = useCallback(
    (message: string) => {
      cancelGenerateCommitMessage()
      return sendCommitRequestOnly(message)
    },
    [cancelGenerateCommitMessage, sendCommitRequestOnly]
  )

  const commit = useCallback(async () => {
    const message = commitMessage.trim()
    if (!message) {
      return false
    }
    return await runGitWorkflow(
      'commit',
      async () => {
        try {
          await sendCommitRequest(message)
        } catch (err) {
          // A refusal never reached Git, so there is no failed commit to fix.
          if (!(err instanceof UnconfirmedCommitError) && !isOfflineRefusal(err)) {
            recordCommitFailure({
              error:
                err instanceof Error
                  ? err.message
                  : translate('sourceControl.commitRunners.commitFailed', 'Commit failed'),
              commitMessage: message,
              stagedEntries
            })
          }
          throw err
        }
      },
      { clearCommitMessage: message }
    )
  }, [commitMessage, recordCommitFailure, runGitWorkflow, sendCommitRequest, stagedEntries])

  // Its hooks may run for minutes, so the screen stays usable; only a commit that was made changes anything.
  const recoverCommit = useEffectEvent(async (sent: SentCommit) => {
    const { wasMade, isLatest } = await recoverCommitRequest(sent.id)
    if (!wasMade) {
      return
    }
    if (isLatest) {
      setCommitMessage((current) => (matchesSentCommitMessage(sent, current) ? '' : current))
    }
    if (mountedRef.current) {
      await loadStatus({ force: true, clearActionErrorOnSuccess: false })
    }
  })
  useEffect(() => {
    if (unansweredCommit) {
      void recoverCommit(unansweredCommit)
    }
  }, [unansweredCommit])

  const runCommitFollowUps = useCallback(
    async (actionId: string, afterCommit: () => Promise<void>) => {
      const message = commitMessage.trim()
      if (!message) {
        return false
      }
      if (busyActionRef.current) {
        return false
      }
      busyActionRef.current = actionId
      setBusyAction(actionId)
      setActionError(null)
      recordCommitFailure(null)
      triggerSelection()
      let didCommit = false
      try {
        if (!(await stagingSettled())) {
          return false
        }
        const { recovered } = await sendCommitRequest(message)
        didCommit = true
        // The commit landed: a kill during the push must not bring its message back, and text typed since stays.
        setCommitMessage((current) => (current.trim() === message ? '' : current))
        // Minutes later another branch may be checked out, so a push or sync waits for a new tap.
        if (!recovered) {
          await afterCommit()
        }
        if (!mountedRef.current) {
          return false
        }
        await loadStatus({ force: true })
        return true
      } catch (err) {
        if (!mountedRef.current) {
          return false
        }
        triggerError()
        const lost = lostWriteText(err)
        const errorMessage =
          lost ??
          (err instanceof Error
            ? err.message
            : translate('sourceControl.commitRunners.actionFailed', 'Source control action failed'))
        const mayHaveCommitted = didCommit || err instanceof UnconfirmedCommitError
        if (!mayHaveCommitted && !isOfflineRefusal(err)) {
          recordCommitFailure({ error: errorMessage, commitMessage: message, stagedEntries })
        }
        if (mayHaveCommitted) {
          await loadStatus({
            clearActionErrorOnSuccess: false,
            force: true
          })
        }
        setActionError(errorMessage, lost === null ? undefined : actionId)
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
      commitMessage,
      loadStatus,
      mountedRef,
      recordCommitFailure,
      sendCommitRequest,
      setActionError,
      setBusyAction,
      setCommitMessage,
      stagedEntries,
      stagingSettled
    ]
  )

  const runCommitSequence = useCallback(
    async (actionId: string, afterCommit: GitStep[]) => {
      return await runCommitFollowUps(actionId, () =>
        runMobileGitSteps(sendGitRequest, afterCommit)
      )
    },
    [runCommitFollowUps, sendGitRequest]
  )

  const runCommitSyncSequence = useCallback(
    async (pushTarget?: GitPushTarget) => {
      return await runCommitFollowUps('commit-sync', () => runGitSyncSteps(pushTarget))
    },
    [runCommitFollowUps, runGitSyncSteps]
  )

  return { commit, runCommitSequence, runCommitSyncSequence }
}
