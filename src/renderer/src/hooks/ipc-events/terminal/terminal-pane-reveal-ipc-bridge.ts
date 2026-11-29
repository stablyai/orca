import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { useAppStore } from '../../../store/index'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { TerminalPaneRevealTarget } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'

/** Map host terminal IDs to prefixed client mirrors before reveal; leaf IDs remain stable. */
function toWindowTabId(target: TerminalPaneRevealTarget & { tabId: string }): string {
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

function windowHoldsTab(tabId: string): boolean {
  return Object.values(useAppStore.getState().tabsByWorktree).some((tabs) =>
    tabs.some((tab) => tab.id === tabId)
  )
}

export function registerTerminalPaneRevealIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onRevealTerminalPane(({ requestId, ...target }) => {
      let revealed = false
      let workspaceShown = false
      try {
        const tabId =
          target.tabId === null ? null : toWindowTabId({ ...target, tabId: target.tabId })
        // A tab this window does not hold yet still shows its workspace, but is reported as not shown.
        const holdsTab = tabId === null || windowHoldsTab(tabId)
        workspaceShown = revealTerminalPane({ ...target, tabId: holdsTab ? tabId : null })
        revealed = holdsTab && workspaceShown
      } catch (error) {
        console.error('Failed to reveal terminal pane:', error)
      } finally {
        // Why: main holds the caller's RPC open until this reply, so a throw must still answer.
        window.api.ui.replyTerminalPaneReveal({ requestId, revealed, workspaceShown })
      }
    })
  )
}
