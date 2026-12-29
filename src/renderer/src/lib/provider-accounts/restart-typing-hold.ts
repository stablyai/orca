import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store/index'
import { readKeyedTerminalInputAt } from '@/store/keyed-subscriptions/terminal-input-activity-store'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

const promptsReadAtByPtyId = new Map<string, number>()

/** Queued restarts of `ptyIds` are called off by typing after `promptsReadAt`; without it, by nothing. */
export function holdRestartsTypedInSince(
  ptyIds: readonly string[],
  promptsReadAt: number | undefined
): void {
  for (const ptyId of ptyIds) {
    if (promptsReadAt === undefined) {
      promptsReadAtByPtyId.delete(ptyId)
    } else {
      promptsReadAtByPtyId.set(ptyId, promptsReadAt)
    }
  }
}

/** Last check before a queued restart is claimed: calls it off, and says so, if someone typed in the pane. */
export function callOffRestartTypedIn(
  ptyId: string,
  pane: { worktreeId: string; tabId: string; leafId: string }
): boolean {
  const promptsReadAt = promptsReadAtByPtyId.get(ptyId)
  if (promptsReadAt === undefined) {
    return false
  }
  promptsReadAtByPtyId.delete(ptyId)
  const state = useAppStore.getState()
  const typedAt = readKeyedTerminalInputAt(
    state.lastTerminalInputAtByPaneKey,
    makePaneKey(pane.tabId, pane.leafId)
  )
  if (typedAt === undefined || typedAt < promptsReadAt) {
    return false
  }
  const agent = state.consumePendingPaneAccountRestart(ptyId)
  if (agent) {
    void loadChunkWithRetry(() => import('./account-switch-toasts'), {
      reloadKey: 'account-switch-toasts'
    })
      .then((toasts) =>
        toasts.announceAgentHeldForUnsentText({ agent, worktreeId: pane.worktreeId })
      )
      .catch((error: unknown) => console.error('Failed to announce a held restart:', error))
  }
  return true
}
