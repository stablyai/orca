import { beginWorkspaceNavigation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { workspaceRevealTarget } from '@/lib/workspace/activation/workspace-navigation-target'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '../../../store/index'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'

/** Map host terminal IDs to prefixed client mirrors before reveal; leaf IDs remain stable. */
function toWindowTabId(tabId: string, runtimeEnvironmentId: string | null): string {
  return runtimeEnvironmentId && !isWebTerminalSurfaceTabId(tabId)
    ? toWebTerminalSurfaceTabId(tabId)
    : tabId
}

export function registerTerminalPaneRevealIpcBridge(unsubs: (() => void)[]): void {
  const controller = new AbortController()
  unsubs.push(
    () => controller.abort(),
    window.api.ui.onRevealTerminalPane(async ({ requestId, ...target }) => {
      let revealed = false
      try {
        const { executionHostId, runtimeEnvironmentId, isLive } = workspaceRevealTarget(
          useAppStore.getState,
          target,
          controller.signal
        )
        if (!target.executionHostId && !isLive()) {
          return
        }
        const tabId = toWindowTabId(target.tabId, runtimeEnvironmentId)
        const isCurrent = beginWorkspaceNavigation(() => isLive(tabId))
        const { revealTerminalPane } = await loadChunkWithRetry(
          () => import('@/lib/workspace/activation/reveal-terminal-pane'),
          { reloadKey: 'reveal-terminal-pane', canRecover: isCurrent }
        )
        if (isCurrent()) {
          revealed = revealTerminalPane({ ...target, executionHostId, tabId })
        }
      } catch (error) {
        console.error('Failed to reveal terminal pane:', error)
      } finally {
        // Why: main holds the caller's RPC open until this reply, so a throw must still answer.
        window.api.ui.replyTerminalPaneReveal({ requestId, revealed })
      }
    })
  )
}
