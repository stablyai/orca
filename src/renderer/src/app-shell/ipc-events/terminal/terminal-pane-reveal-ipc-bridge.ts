import { revealAgentPaneUntilShown } from '@/lib/workspace/activation/reveal-agent-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { isTabOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { isStructuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  TerminalPaneRevealTarget,
  TerminalPaneRevealPayload
} from '#shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'

/** Map host terminal IDs to prefixed client mirrors before reveal; leaf IDs remain stable. */
function toWindowTarget(target: TerminalPaneRevealTarget): TerminalPaneRevealTarget {
  // A chat keeps its host id, and has no split panes.
  if (isStructuredAgentSessionHostTabId(target.tabId)) {
    return { ...target, leafId: null }
  }
  const host = parseExecutionHostId(target.executionHostId)
  const environmentId = host
    ? host.kind === 'runtime'
      ? host.environmentId
      : null
    : // Why: reveal only focuses a tab; a twin keeps the id the caller named.
      runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), target.worktreeId)
  return environmentId && !isWebTerminalSurfaceTabId(target.tabId)
    ? { ...target, tabId: toWebTerminalSurfaceTabId(target.tabId) }
    : target
}

async function revealTarget({
  tabId,
  requireOwner,
  ...target
}: TerminalPaneRevealPayload): Promise<boolean> {
  if (tabId) {
    const pane = toWindowTarget({ ...target, tabId })
    // 请求途中移走的面板不能以再次转发代替显示确认。
    if (
      requireOwner &&
      !isTabOwnedByThisWindow(pane.worktreeId, pane.tabId, pane.executionHostId)
    ) {
      return false
    }
    return revealAgentPaneUntilShown(pane)
  }
  const { worktreeId, executionHostId } = target
  return (
    activateAndRevealWorkspace(worktreeId, executionHostId ? { executionHostId } : undefined) !==
    false
  )
}

export function registerTerminalPaneRevealIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onRevealTerminalPane(async ({ requestId, ...target }) => {
      let revealed = false
      try {
        revealed = await revealTarget(target)
      } catch (error) {
        console.error('Failed to reveal terminal pane:', error)
      } finally {
        // Why: main holds the caller's RPC open until this reply, so a throw must still answer.
        window.api.ui.replyTerminalPaneReveal({ requestId, revealed })
      }
    })
  )
}
