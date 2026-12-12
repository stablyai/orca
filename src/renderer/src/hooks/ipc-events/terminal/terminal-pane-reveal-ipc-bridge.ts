import { beginTerminalPaneReveal } from '@/lib/workspace/activation/reveal-terminal-pane'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { findRegisteredTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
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

function isWindowTerminalPaneSelected(target: TerminalPaneRevealTarget): boolean {
  const { tabId } = target
  const state = useAppStore.getState()
  const activeTab = state.getActiveTab(target.worktreeId)
  const pane = findRegisteredTerminalTab(tabId, target.worktreeId)
    ?.tab.getManager()
    ?.getActivePane()
  return (
    state.activeTabIdByWorktree[target.worktreeId] === tabId &&
    (!activeTab || (activeTab.contentType === 'terminal' && activeTab.entityId === tabId)) &&
    (!target.executionHostId ||
      (activeTab?.executionHostId ?? state.activeWorkspaceExecutionHostId) ===
        target.executionHostId) &&
    !!pane?.container.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    (target.leafId === null || pane.leafId === target.leafId)
  )
}

async function revealWindowTerminalPane(request: TerminalPaneRevealTarget): Promise<boolean> {
  const target = { ...request, tabId: toWindowTabId(request) }
  const reveal = beginTerminalPaneReveal(target, { collapseExpandedPane: true })
  if (!reveal) {
    return false
  }
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const nextFrame = new Promise<void>((resolve) => {
    frame = requestAnimationFrame(() => resolve())
  })
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, 250)
  })
  try {
    await Promise.race([nextFrame, deadline])
    // Hidden windows can suspend the frame that dispatches focus until main raises the window.
    reveal.focusPendingPane?.()
    if (isWindowTerminalPaneSelected(target)) {
      return true
    }
    await deadline
    return isWindowTerminalPaneSelected(target)
  } finally {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
  }
}

export function registerTerminalPaneRevealIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onRevealTerminalPane(async ({ requestId, ...target }) => {
      let revealed = false
      try {
        revealed = await revealWindowTerminalPane(target)
      } catch (error) {
        console.error('Failed to reveal terminal pane:', error)
      } finally {
        // Why: main holds the caller's RPC open until this reply, so a throw must still answer.
        window.api.ui.replyTerminalPaneReveal({ requestId, revealed })
      }
    })
  )
}
