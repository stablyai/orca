import { useAppStore } from '@/store/index'
import { subscribeMountedTerminalTabChanges } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import type { AccountRestartAgent } from '@/store/terminals/terminal-contracts'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'

let executorInstalled = false
let executorGeneration = 0
let sweepQueued = false

export function hasAddedPendingCodexPaneRestart(
  current: Record<string, AccountRestartAgent>,
  previous: Record<string, AccountRestartAgent>
): boolean {
  if (current === previous) {
    return false
  }
  return Object.keys(current).some((ptyId) => !previous[ptyId])
}

/** Installed once at app startup; returns the uninstaller (tests). */
export function installCodexDetachedPaneRestartExecutor(): () => void {
  executorInstalled = true
  const generation = ++executorGeneration
  const unsubscribe = useAppStore.subscribe((state, previousState) => {
    if (
      hasAddedPendingCodexPaneRestart(
        state.pendingPaneAccountRestarts,
        previousState.pendingPaneAccountRestarts
      )
    ) {
      scheduleClaimSweep()
    }
  })
  const unsubscribeMountedTabs = subscribeMountedTerminalTabChanges(() => {
    if (!sweepQueued && Object.keys(useAppStore.getState().pendingPaneAccountRestarts).length > 0) {
      scheduleClaimSweep()
    }
  })
  scheduleClaimSweep()
  return () => {
    unsubscribe()
    unsubscribeMountedTabs()
    if (executorGeneration === generation) {
      executorInstalled = false
      executorGeneration += 1
      sweepQueued = false
    }
  }
}

function scheduleClaimSweep(): void {
  if (!executorInstalled) {
    return
  }
  if (sweepQueued) {
    return
  }
  sweepQueued = true
  const generation = executorGeneration
  // Exact mounted-owner checks fence the claim; a microtask only exits the store write.
  queueMicrotask(() => {
    if (!executorInstalled || executorGeneration !== generation) {
      return
    }
    sweepQueued = false
    // An empty queue sweeps nothing, so idle boot never loads the restart executor.
    if (Object.keys(useAppStore.getState().pendingPaneAccountRestarts).length === 0) {
      return
    }
    void loadChunkWithRetry(() => import('./codex-detached-pane-restart'), {
      reloadKey: 'codex-detached-pane-restart',
      canRecover: () => executorInstalled && executorGeneration === generation
    })
      .then(({ sweepUnclaimedCodexPaneRestarts }) =>
        executorInstalled && executorGeneration === generation
          ? sweepUnclaimedCodexPaneRestarts(scheduleClaimSweep)
          : undefined
      )
      .catch((err: unknown) => {
        console.warn('[codex-restart] detached restart sweep failed:', err)
      })
  })
}
