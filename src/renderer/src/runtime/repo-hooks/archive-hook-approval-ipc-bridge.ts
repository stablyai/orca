import { useAppStore } from '@/store'
import { ARCHIVE_HOOK_APPROVAL_TIMEOUT_MS } from '../../../../shared/worktree/removal/archive-hook-decision'
import { answerArchiveHookApproval } from './archive-hook-approval-answer'

export function registerArchiveHookApprovalIpcBridge(unsubs: (() => void)[]): void {
  const active = new Set<AbortController>()
  const stopListening = window.api.ui.onArchiveHookApprovalRequest(
    ({ requestId, inspectionToken, prefetchedArchiveScript, ...request }) => {
      const state = useAppStore.getState()
      // Before trust and the repo catalog load, an approval could read as missing or unambiguous.
      if (!state.persistedUIReady || !state.workspaceSessionReady) {
        window.api.ui.replyArchiveHookApproval({ requestId, decision: 'undecided' })
        return
      }
      const controller = new AbortController()
      active.add(controller)
      const deadline = setTimeout(() => controller.abort(), ARCHIVE_HOOK_APPROVAL_TIMEOUT_MS)
      // Main holds the caller's RPC open until this reply or timeout; retired requests never send late replies.
      void answerArchiveHookApproval(state, request, {
        signal: controller.signal,
        inspectionToken,
        prefetchedArchiveScript
      })
        .catch(() => ({ decision: 'undecided' as const }))
        .then((approval) => {
          if (!controller.signal.aborted) {
            window.api.ui.replyArchiveHookApproval({ requestId, ...approval })
          }
        })
        .finally(() => {
          clearTimeout(deadline)
          active.delete(controller)
        })
    }
  )
  unsubs.push(() => {
    stopListening()
    for (const controller of active) {
      controller.abort()
    }
    active.clear()
  })
}
