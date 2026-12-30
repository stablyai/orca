import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS } from '../../../../../src/shared/git/commands/git-write-rpc-timeout'
import { translate } from '../../../i18n/mobile-i18n'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { interpretOrThrowRefusalMessage } from '../../../transport/rpc/rpc-refusal-message'
import { reviewGitDiscard } from './mobile-diff-review-git-operations'
import { triggerError, triggerMediumImpact } from '../../../platform/haptics/haptics'
import type { StagingQueueHandle } from '../../changes/use-staging-queue'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'

type GitActionsInput = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  staging: StagingQueueHandle
  branch: string | undefined
  setActionError: Dispatch<SetStateAction<string | null>>
  setBusyAction: Dispatch<SetStateAction<string | null>>
  loadReviewData: () => Promise<void>
}

export function useMobileDiffReviewGitActions(input: GitActionsInput) {
  const { client, connState, worktreeId, staging, branch } = input
  const { setActionError, setBusyAction, loadReviewData } = input
  const { move, settled, clearFailure } = staging

  const discardFile = useCallback(
    async (item: MobileDiffReviewQueueItem): Promise<void> => {
      setActionError(null)
      clearFailure()
      if (!client || connState !== 'connected') {
        triggerError()
        setActionError(translate('common.waitingForHost', 'Waiting for host…'))
        return
      }
      setBusyAction(`git.discard:${item.filePath}`)
      // Discard follows a destructive confirm, which is the medium kind.
      triggerMediumImpact()
      const failureMessage = translate(
        'session.useDiffReviewGitActions.actionFailed',
        'Source control action failed'
      )
      try {
        if (!(await settled())) {
          return
        }
        const response = await reviewGitDiscard.request(
          client,
          { worktree: `id:${worktreeId}`, filePath: item.filePath },
          { responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
        )
        interpretOrThrowRefusalMessage(() => reviewGitDiscard.interpret(response), failureMessage)
        await loadReviewData()
      } catch (err) {
        triggerError()
        setActionError(err instanceof Error ? err.message : failureMessage)
      } finally {
        setBusyAction(null)
      }
    },
    [
      clearFailure,
      client,
      connState,
      loadReviewData,
      setActionError,
      setBusyAction,
      settled,
      worktreeId
    ]
  )

  const moveItem = useCallback(
    (item: MobileDiffReviewQueueItem, to: 'staged' | 'unstaged') => {
      if (item.area === 'branch' || item.area === 'commit') {
        return
      }
      setActionError(null)
      move(
        [{ path: item.filePath, oldPath: item.oldPath, status: item.status, area: item.area }],
        to,
        branch
      )
    },
    [branch, move, setActionError]
  )

  return { discardFile, moveItem }
}
