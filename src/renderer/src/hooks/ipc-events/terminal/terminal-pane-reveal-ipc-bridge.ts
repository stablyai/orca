import { beginWorkspaceNavigation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { workspaceRevealGuard } from '@/lib/workspace/activation/workspace-navigation-target'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { useAppStore } from '../../../store/index'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { TerminalPaneRevealTarget } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'

/** Map host terminal IDs to prefixed client mirrors before reveal; leaf IDs remain stable. */
function toWindowTabId(target: TerminalPaneRevealTarget): string {
  const host = parseExecutionHostId(target.executionHostId)
  const environmentId = host
    ? host.kind === 'runtime'
      ? host.environmentId
      : null
    : // Why: reveal only focuses a tab; a twin keeps the id the caller named.
      runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), target.worktreeId)
  return environmentId && !isWebTerminalSurfaceTabId(target.tabId)
    ? toWebTerminalSurfaceTabId(target.tabId)
    : target.tabId
}

export function registerTerminalPaneRevealIpcBridge(unsubs: (() => void)[]): void {
  const controller = new AbortController()
  unsubs.push(
    () => controller.abort(),
    window.api.ui.onRevealTerminalPane(async ({ requestId, ...target }) => {
      const isCurrent = beginWorkspaceNavigation(controller.signal)
      let revealed = false
      try {
        const isLive = workspaceRevealGuard(useAppStore.getState, target)
        const { revealTerminalPane } = await loadChunkWithRetry(
          () => import('@/lib/workspace/activation/reveal-terminal-pane'),
          { reloadKey: 'reveal-terminal-pane', canRecover: () => isCurrent() && isLive() }
        )
        if (isCurrent()) {
          revealed = revealTerminalPane({ ...target, tabId: toWindowTabId(target) })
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
