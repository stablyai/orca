import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { triggerError, triggerSelection } from '../../platform/haptics/haptics'
import type { LoadStatusOptions } from '../changes/mobile-source-control-screen-state'
import type { MobileGitSyncOptions } from '../git/use-mobile-git-requests'
import { UnconfirmedCommitError } from './unconfirmed-commit'
import type {
  MobileCommitFailureRecovery,
  RecordMobileCommitFailure
} from './mobile-commit-failure-recovery'

type GitStep = { method: string; params?: Record<string, unknown> }
type SendGitRequest = <T>(method: string, params?: Record<string, unknown>) => Promise<T>
type RunGitWorkflow = (
  actionId: string,
  runner: () => Promise<void>,
  // The committed message; the field is cleared only while it still holds that text.
  options?: { clearCommitMessage?: string }
) => Promise<boolean>

type Params = {
  commitMessage: string
  stagedEntries: MobileCommitFailureRecovery['stagedEntries']
  sendGitRequest: SendGitRequest
  sendCommitRequest: (message: string) => Promise<{ recovered: boolean }>
  cancelGenerateCommitMessage: () => void
  runGitSyncSteps: (options?: MobileGitSyncOptions) => Promise<void>
  runGitWorkflow: RunGitWorkflow
  loadStatus: (options?: LoadStatusOptions) => Promise<boolean>
  mountedRef: MutableRefObject<boolean>
  busyActionRef: MutableRefObject<string | null>
  setBusyAction: (next: string | null) => void
  setActionError: (next: string | null) => void
  setCommitMessage: Dispatch<SetStateAction<string>>
  recordCommitFailure: RecordMobileCommitFailure
}

export function useMobileSourceControlCommitRunners(params: Params) {
  const {
    commitMessage,
    stagedEntries,
    sendGitRequest,
    sendCommitRequest: sendCommitRequestOnly,
    cancelGenerateCommitMessage,
    runGitSyncSteps,
    runGitWorkflow,
    loadStatus,
    mountedRef,
    busyActionRef,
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
          if (!(err instanceof UnconfirmedCommitError)) {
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
        const errorMessage =
          err instanceof Error
            ? err.message
            : translate('sourceControl.commitRunners.actionFailed', 'Source control action failed')
        const mayHaveCommitted = didCommit || err instanceof UnconfirmedCommitError
        if (!mayHaveCommitted) {
          recordCommitFailure({ error: errorMessage, commitMessage: message, stagedEntries })
        }
        if (mayHaveCommitted) {
          await loadStatus({
            clearActionErrorOnSuccess: false,
            force: true
          })
        }
        setActionError(errorMessage)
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
      stagedEntries
    ]
  )

  const runCommitSequence = useCallback(
    async (actionId: string, afterCommit: GitStep[]) => {
      return await runCommitFollowUps(actionId, async () => {
        for (const step of afterCommit) {
          await sendGitRequest<unknown>(step.method, step.params)
        }
      })
    },
    [runCommitFollowUps, sendGitRequest]
  )

  const runCommitSyncSequence = useCallback(async () => {
    return await runCommitFollowUps(
      'commit-sync',
      async () => await runGitSyncSteps({ afterCommit: true })
    )
  }, [runCommitFollowUps, runGitSyncSteps])

  return { commit, runCommitSequence, runCommitSyncSequence }
}
