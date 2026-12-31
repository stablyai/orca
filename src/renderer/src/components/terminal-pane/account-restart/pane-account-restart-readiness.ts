import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { recognizeAgentProcess } from '#shared/agent-status/process/agent-process-recognition'
import {
  confirmRuntimeTerminalForegroundProcess,
  isPromptEditorOpenInTerminal
} from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { announceHeldTerminal } from '@/lib/provider-accounts/restart-typing-hold'
import { warnRunningSessionsUnchecked } from '@/lib/provider-accounts/account-switch-unchecked-toast'
import { resolveCodexPaneSelectionLaneKey } from '@/lib/agent-session/accounts/codex-pane-selection-lane'
import type { AppState } from '@/store/types'
import type { AccountRestartAgent } from '@/store/terminals/terminal-contracts'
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

type Readiness = 'ready' | 'unchecked' | 'editing'

async function readReadiness(ptyId: string, agent: AccountRestartAgent): Promise<Readiness> {
  const process = await confirmRuntimeTerminalForegroundProcess(ptyId)
  const running = recognizeAgentProcess(process)?.agent
  if (running !== agent && !(agent === 'claude' && running === 'claude-agent-teams')) {
    return 'unchecked'
  }
  return (await isPromptEditorOpenInTerminal(ptyId)) ? 'editing' : 'ready'
}

const confirming = new Map<string, Promise<Readiness>>()
const scans = new PrioritySemaphore(4)

/** Mount and queue changes may wake the same pane while the host is answering. */
export async function confirmQueuedAccountRestart(
  ptyId: string,
  tab: TerminalTab | undefined
): Promise<boolean> {
  const state = useAppStore.getState()
  const agent = state.pendingPaneAccountRestarts[ptyId]
  if (!agent) {
    return false
  }
  if (
    agent === 'codex' ||
    typeof window.api.pty.confirmForegroundProcess !== 'function' ||
    (tab && resolveCodexPaneSelectionLaneKey({ state, tab, ptyId }) !== 'host')
  ) {
    return true
  }
  const key = `${agent}:${ptyId}`
  let read = confirming.get(key)
  if (!read) {
    read = scans
      .acquire(0)
      .then((release) => readReadiness(ptyId, agent).finally(release))
      .finally(() => confirming.delete(key))
    confirming.set(key, read)
  }
  const readiness = await read
  const current = useAppStore.getState()
  if (current.pendingPaneAccountRestarts[ptyId] !== agent) {
    return false
  }
  if (readiness === 'ready') {
    return true
  }
  current.consumePendingPaneAccountRestart(ptyId)
  if (readiness === 'editing') {
    announceHeldTerminal({ agent, worktreeId: tab?.worktreeId ?? '' })
  } else {
    warnRunningSessionsUnchecked(agent)
  }
  return false
}
