import { revealAgentPaneUntilShown } from '@/lib/workspace/activation/reveal-agent-pane'
import type { WaitForShownTerminalPaneOptions } from '@/lib/workspace/activation/shown-terminal-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { useAppStore } from '@/store/index'
import { isStructuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  TerminalPaneRevealTarget,
  TerminalRevealTarget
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

async function revealTarget(
  { tabId, ...target }: TerminalRevealTarget,
  options?: WaitForShownTerminalPaneOptions
): Promise<boolean> {
  if (
    options?.signal?.aborted ||
    (options?.deadlineAtMs !== undefined && Date.now() >= options.deadlineAtMs)
  ) {
    return false
  }
  if (tabId) {
    return revealAgentPaneUntilShown(toWindowTarget({ ...target, tabId }), options)
  }
  const { worktreeId, executionHostId } = target
  return (
    activateAndRevealWorkspace(worktreeId, executionHostId ? { executionHostId } : undefined) !==
    false
  )
}

export function registerTerminalPaneRevealIpcBridge(unsubs: (() => void)[]): void {
  const activeReveals = new Map<string, AbortController>()
  const unsub = window.api.ui.onRevealTerminalPane(async (request) => {
    if (request.cancel) {
      activeReveals.get(request.requestId)?.abort()
      return
    }
    const { requestId, deadlineAtMs, cancel: _cancel, ...target } = request
    const controller = new AbortController()
    activeReveals.set(requestId, controller)
    let revealed = false
    try {
      revealed = await revealTarget(target, {
        ...(deadlineAtMs !== undefined ? { deadlineAtMs } : {}),
        signal: controller.signal
      })
    } catch (error) {
      console.error('Failed to reveal terminal pane:', error)
    } finally {
      activeReveals.delete(requestId)
      // Why: main holds the caller's RPC open until this reply, so a throw must still answer.
      window.api.ui.replyTerminalPaneReveal({
        requestId,
        revealed: controller.signal.aborted ? false : revealed
      })
    }
  })
  unsubs.push(() => {
    for (const controller of activeReveals.values()) {
      controller.abort()
    }
    activeReveals.clear()
    unsub()
  })
}
