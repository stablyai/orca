import { useCallback, useLayoutEffect, useRef } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import type { GitPushTarget } from '#shared/worktree/types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendMobileGitRequest } from '../git/mobile-git-request'
import { offlineRefusal } from '../../query/offline-refusal'
import type { GitStep } from './use-force-push-confirm'

type RunGitWorkflow = (actionId: string, runner: () => Promise<void>) => Promise<boolean>

type Params = {
  client: RpcClient | null
  sendGitRequest: SendMobileGitRequest
  runGitWorkflow: RunGitWorkflow
  runGitSequence: (actionId: string, steps: GitStep[]) => Promise<boolean>
  runGitSync: (actionId: string, pushTarget?: GitPushTarget) => Promise<boolean>
  commit: () => Promise<boolean>
  runCommitSequence: (actionId: string, afterCommit: GitStep[]) => Promise<boolean>
  runCommitSyncSequence: (pushTarget?: GitPushTarget) => Promise<boolean>
  confirmForcePush: (steps: readonly GitStep[], commitsFirst: boolean) => Promise<boolean>
  setShowActionSheet: (next: boolean) => void
}

export function useMobileSourceControlActionSheetRunners(params: Params) {
  const {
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
  } = params

  // An answer can come after a reconnect, so what runs then is this render's, not the tap's.
  const latest = useRef({ runCommitSequence, runGitSequence })
  useLayoutEffect(() => {
    latest.current = { runCommitSequence, runGitSequence }
  })

  const runActionSheetCommit = useCallback(async () => {
    await commit()
    setShowActionSheet(false)
  }, [commit, setShowActionSheet])

  const runActionSheetCommitSequence = useCallback(
    async (actionId: string, afterCommit: GitStep[]) => {
      if (await confirmForcePush(afterCommit, true)) {
        await latest.current.runCommitSequence(actionId, afterCommit)
      }
      setShowActionSheet(false)
    },
    [confirmForcePush, setShowActionSheet]
  )

  const runActionSheetCommitSync = useCallback(
    async (pushTarget?: GitPushTarget) => {
      await runCommitSyncSequence(pushTarget)
      setShowActionSheet(false)
    },
    [runCommitSyncSequence, setShowActionSheet]
  )

  const runActionSheetGitSequence = useCallback(
    async (actionId: string, steps: GitStep[]) => {
      if (await confirmForcePush(steps, false)) {
        await latest.current.runGitSequence(actionId, steps)
      }
      setShowActionSheet(false)
    },
    [confirmForcePush, setShowActionSheet]
  )

  const runActionSheetGitSync = useCallback(
    async (pushTarget?: GitPushTarget) => {
      await runGitSync('sync', pushTarget)
      setShowActionSheet(false)
    },
    [runGitSync, setShowActionSheet]
  )

  // The row shows the base it rebases onto, so the press sends that same ref.
  const runActionSheetRebase = useCallback(
    async (baseRef: string | null) => {
      await runGitWorkflow('rebase', async () => {
        if (!client) {
          throw new Error(offlineRefusal())
        }
        if (!baseRef) {
          throw new Error(
            translate(
              'sourceControl.actionSheetRunners.noBaseBranch',
              'No base branch to rebase onto'
            )
          )
        }
        await sendGitRequest('git.rebaseFromBase', { baseRef })
      })
      setShowActionSheet(false)
    },
    [client, runGitWorkflow, sendGitRequest, setShowActionSheet]
  )

  return {
    runActionSheetCommit,
    runActionSheetCommitSequence,
    runActionSheetCommitSync,
    runActionSheetGitSequence,
    runActionSheetGitSync,
    runActionSheetRebase
  }
}
