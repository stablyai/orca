import { beginWorkspaceNavigation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { workspaceRevealTarget } from '@/lib/workspace/activation/workspace-navigation-target'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { useAppStore } from '../../../store/index'
import type { TerminalPaneRevealTarget } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'

/** Map host terminal IDs to prefixed client mirrors before reveal; leaf IDs remain stable. */
function toWindowTabId(target: TerminalPaneRevealTarget): string {
  const owner = runtimeEnvironmentIdForWorkspaceOwner(useAppStore.getState(), {
    workspaceId: target.worktreeId,
    hostId: target.executionHostId ?? undefined
  })
  return owner.kind === 'resolved' &&
    owner.environmentId &&
    !isWebTerminalSurfaceTabId(target.tabId)
    ? toWebTerminalSurfaceTabId(target.tabId)
    : target.tabId
}

export function registerTerminalPaneRevealIpcBridge(unsubs: (() => void)[]): void {
  const controller = new AbortController()
  unsubs.push(
    () => controller.abort(),
    window.api.ui.onRevealTerminalPane(async ({ requestId, ...target }) => {
      let revealed = false
      try {
        const { executionHostId, isLive } = workspaceRevealTarget(
          useAppStore.getState,
          target,
          controller.signal
        )
        const tabId = toWindowTabId({ ...target, executionHostId })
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
