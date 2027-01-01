import { useCallback } from 'react'
import { requireGitStageWorktreeScopeReceipt } from '../../../../src/shared/git/paths/git-stage-worktree-scope'
import { isMobileGitStageableEntry } from '../changes/mobile-git-status'
import type { StageableFile, StagingSide } from '../changes/staging-moves'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../git/git-status-reply-schema'
import type { SendMobileGitRequest } from '../git/mobile-git-request'

type Params = {
  status: MobileGitStatusResult | null
  moveFiles: (files: readonly StageableFile[], to: StagingSide) => void
  runGitWorkflow: (actionId: string, runner: () => Promise<void>) => Promise<boolean>
  sendGitRequest: SendMobileGitRequest
}

export function useMobileStageAllRunner({
  status,
  moveFiles,
  runGitWorkflow,
  sendGitRequest
}: Params): () => Promise<void> {
  // The loose schema carries this only when the host publishes it; older hosts omit it.
  const isStatusCapped = status?.didHitLimit === true
  const entries = status?.entries
  return useCallback(async () => {
    if (isStatusCapped) {
      // Send no paths: older hosts strip scope and must fail the receipt check rather than silently stage a partial list.
      await runGitWorkflow('stage-all', async () => {
        const reply = await sendGitRequest('git.bulkStage', {
          filePaths: [],
          scope: 'all'
        })
        requireGitStageWorktreeScopeReceipt(reply, 'all')
      })
      return
    }
    moveFiles(entries?.filter(isMobileGitStageableEntry) ?? [], 'staged')
  }, [entries, isStatusCapped, moveFiles, runGitWorkflow, sendGitRequest])
}
