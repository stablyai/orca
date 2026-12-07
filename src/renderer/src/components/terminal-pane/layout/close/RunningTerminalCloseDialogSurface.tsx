import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import CloseTerminalDialog from './CloseTerminalDialog'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { runSleepWorktree } from '@/components/sidebar/workspace-actions/sleep/sleep-worktree-flow'
import { revalidateTerminalCloseSleep } from '@/components/terminal/tab-lifecycle/terminal-close-sleep'

export default function RunningTerminalCloseDialogSurface(): React.JSX.Element {
  const request = useRunningTerminalCloseConfirmStore((state) => state.runningTerminalCloseConfirm)
  const pendingSleep = useRef<typeof request>(null)
  const [pendingSleepRequest, setPendingSleepRequest] = useState<typeof request>(null)
  const confirmClose = useRunningTerminalCloseConfirmStore(
    (state) => state.confirmRunningTerminalClose
  )
  const confirmAllCloses = useRunningTerminalCloseConfirmStore(
    (state) => state.confirmAllRunningTerminalCloses
  )
  const dismissClose = useRunningTerminalCloseConfirmStore(
    (state) => state.dismissRunningTerminalClose
  )
  const updateSettings = useAppStore((state) => state.updateSettings)
  // Process probes can overlap the synchronous pinned queue; wait instead of stacking modal focus traps.
  const pinnedRequest = useAppStore((state) => state.pinnedTabCloseConfirm)
  const blockedByPinned = pinnedRequest !== null
  const wasBlockedByPinned = useRef(false)
  const recheckOffer = useRunningTerminalCloseConfirmStore(
    (state) => state.recheckRunningTerminalCloseSleepOffer
  )
  useEffect(() => {
    if (wasBlockedByPinned.current && !blockedByPinned) {
      recheckOffer()
    }
    wasBlockedByPinned.current = blockedByPinned
  }, [blockedByPinned, recheckOffer])
  const worktreeId = request?.worktreeId
  const workspaceName = useAppStore((state) => {
    const worktree = worktreeId ? findWorktreeById(state, worktreeId) : null
    return worktree ? resolveWorktreeDisplayName(worktree) : undefined
  })

  return (
    <CloseTerminalDialog
      open={request !== null && pinnedRequest === null}
      copyKind={request?.copyKind ?? 'command'}
      // Pass the queued subject so checkbox reset runs even while the dialog stays open.
      {...(request ? { subjectKey: request.terminalTabId } : {})}
      workspaceName={workspaceName}
      sleepPending={request !== null && pendingSleepRequest === request}
      // Validate before canceling; the tab stays listed so sleep can capture its resume record.
      {...(request?.canSleepInstead && worktreeId
        ? {
            onSleepInstead: async () => {
              if (pendingSleep.current === request) {
                return
              }
              pendingSleep.current = request
              setPendingSleepRequest(request)
              try {
                const eligible = await revalidateTerminalCloseSleep(
                  worktreeId,
                  request.terminalTabId
                ).catch(() => false)
                const store = useRunningTerminalCloseConfirmStore
                if (store.getState().runningTerminalCloseConfirm !== request) {
                  return
                }
                if (!eligible) {
                  store.setState({
                    runningTerminalCloseConfirm: { ...request, canSleepInstead: false }
                  })
                  return
                }
                if (dismissClose()) {
                  await runSleepWorktree(worktreeId)
                }
              } finally {
                if (pendingSleep.current === request) {
                  pendingSleep.current = null
                  setPendingSleepRequest((current) => (current === request ? null : current))
                }
              }
            }
          }
        : {})}
      onCancel={dismissClose}
      onConfirm={(dontAskAgain) => {
        if (dontAskAgain) {
          void updateSettings({ skipCloseTerminalWithRunningProcessConfirm: true })
          // Why: the user just opted out of this prompt; a queued one must not still appear.
          confirmAllCloses()
          return
        }
        confirmClose()
      }}
    />
  )
}
