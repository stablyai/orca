import {
  gitStageParams,
  worktreeChange
} from '../../../../../src/shared/git/paths/git-worktree-change'
import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { interpretOrThrowRefusalMessage } from '../../../transport/rpc/rpc-refusal-message'
import {
  MOBILE_DIFF_REVIEW_GIT_MUTATIONS,
  reviewGitBulkUnstage,
  reviewGitBulkStage
} from './mobile-diff-review-git-operations'
import { getUnstageablePaths } from '../../changes/mobile-git-status'
import {
  triggerError,
  triggerSelection,
  triggerMediumImpact
} from '../../../platform/haptics/haptics'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import type { GitMutationMethod } from '../diff-state/mobile-diff-review-screen-model'

type GitActionsInput = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  setActionError: Dispatch<SetStateAction<string | null>>
  setBusyAction: Dispatch<SetStateAction<string | null>>
  loadReviewData: () => Promise<void>
}

export function useMobileDiffReviewGitActions(input: GitActionsInput) {
  const { client, connState, worktreeId, setActionError, setBusyAction, loadReviewData } = input

  const runGitMutation = useCallback(
    // Resolves whether the mutation landed, so callers can move on only after it did.
    async (method: GitMutationMethod, item: MobileDiffReviewQueueItem): Promise<boolean> => {
      if (!client || connState !== 'connected') {
        triggerError()
        setActionError(translate('common.waitingForHost', 'Waiting for host…'))
        return false
      }
      setBusyAction(`${method}:${item.filePath}`)
      setActionError(null)
      // Discard follows a destructive confirm, which is the medium kind; stage and unstage tick.
      if (method === 'git.discard') {
        triggerMediumImpact()
      } else {
        triggerSelection()
      }
      try {
        const failureMessage = translate(
          'session.useDiffReviewGitActions.actionFailed',
          'Source control action failed'
        )
        const row = {
          path: item.filePath,
          oldPath: item.oldPath,
          status: item.status,
          area: item.area
        }
        const change = worktreeChange(row)
        const filePaths =
          method === 'git.unstage' && item.area === 'staged'
            ? getUnstageablePaths([{ ...row, area: item.area }])
            : []
        if (filePaths.length > 1 || (method === 'git.stage' && typeof change !== 'string')) {
          const bulk = method === 'git.stage' ? reviewGitBulkStage : reviewGitBulkUnstage
          const response = await bulk.request(client, {
            worktree: `id:${worktreeId}`,
            ...(method === 'git.stage' ? gitStageParams([change]) : { filePaths })
          })
          interpretOrThrowRefusalMessage(() => bulk.interpret(response), failureMessage)
        } else {
          const mutation = MOBILE_DIFF_REVIEW_GIT_MUTATIONS[method]
          const response = await mutation.request(client, {
            worktree: `id:${worktreeId}`,
            filePath: method === 'git.discard' ? change : item.filePath
          })
          interpretOrThrowRefusalMessage(() => mutation.interpret(response), failureMessage)
        }
        await loadReviewData()
        return true
      } catch (err) {
        if ((method === 'git.discard' || method === 'git.stage') && item.status === 'renamed') {
          await loadReviewData().catch(() => undefined)
        }
        triggerError()
        setActionError(
          err instanceof Error
            ? err.message
            : translate(
                'session.useDiffReviewGitActions.actionFailed',
                'Source control action failed'
              )
        )
        return false
      } finally {
        setBusyAction(null)
      }
    },
    [client, connState, loadReviewData, setActionError, setBusyAction, worktreeId]
  )

  return { runGitMutation }
}
