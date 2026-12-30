import { confirmAgentForeground } from '#shared/agent-status/process/agent-process-recognition'
import { confirmRuntimeTerminalForegroundProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'

/** PTYs whose queued account restart this tab runs: any Codex at once, and this tab's own Claude and agy panes. */
export function selectReadyAccountRestartPtyIds(state: AppState, tabId: string): string[] {
  const pending = state.pendingPaneAccountRestarts
  const ready = Object.keys(pending).filter((ptyId) => pending[ptyId] === 'codex')
  const ptyIdsByLeafId = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {}
  for (const ptyId of Object.values(ptyIdsByLeafId)) {
    if (pending[ptyId] && pending[ptyId] !== 'codex') {
      ready.push(ptyId)
    }
  }
  return ready
}

const paneBoundListeners = new Map<string, Set<() => void>>()

/** A queued restart can arrive before its pane's transport attaches; the attach must wake the tab's executor. */
export function notifyQueuedRestartPaneBound(tabId: string, ptyId: string): void {
  if (!(ptyId in useAppStore.getState().pendingPaneAccountRestarts)) {
    return
  }
  for (const listener of paneBoundListeners.get(tabId) ?? []) {
    listener()
  }
}

export function onQueuedRestartPaneBound(tabId: string, listener: () => void): () => void {
  const listeners = paneBoundListeners.get(tabId) ?? new Set()
  listeners.add(listener)
  paneBoundListeners.set(tabId, listeners)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      paneBoundListeners.delete(tabId)
    }
  }
}

const confirming = new Map<string, Promise<string | null>>()

/** Mount and queue changes may wake the same pane while the host is answering. */
function confirmForegroundProcess(ptyId: string): Promise<string | null> {
  const read =
    confirming.get(ptyId) ??
    confirmRuntimeTerminalForegroundProcess(ptyId).finally(() => confirming.delete(ptyId))
  confirming.set(ptyId, read)
  return read
}

export async function confirmQueuedAccountRestart(ptyId: string): Promise<boolean> {
  const agent = useAppStore.getState().pendingPaneAccountRestarts[ptyId]
  if (!agent) {
    return false
  }
  const running = await confirmAgentForeground({ confirmForegroundProcess }, ptyId, agent)
  const state = useAppStore.getState()
  if (state.pendingPaneAccountRestarts[ptyId] !== agent) {
    return false
  }
  if (running === true) {
    return true
  }
  state.consumePendingPaneAccountRestart(ptyId)
  if (agent === 'codex') {
    state.reopenCodexRestartPrompt(ptyId)
  }
  return false
}
