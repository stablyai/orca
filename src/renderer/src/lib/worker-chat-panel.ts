// The worker the Activity panel shows beside the chat that started it.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { openOrchestrationWorker } from '@/lib/open-orchestration-worker'
import { selectWorkerChatBeside } from '@/lib/worker-chat-beside'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { createListenerSet } from '#shared/collections/listener-set'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** Keeps the worker itself: a finished one can leave the chat's list while its chat stays open. */
type OpenedWorker = { chat: string; worker: OrchestrationSessionWorker }

let opened: OpenedWorker | null = null
const listeners = createListenerSet()

function setOpened(next: OpenedWorker | null): void {
  opened = next
  listeners.notify()
}

export function closeWorkerChatPanel(): void {
  setOpened(null)
}

/** The worker opened from `chat`, as it was then, or null while its list shows. */
export function useOpenedWorker(chat: string | undefined): OrchestrationSessionWorker | null {
  const current = useSyncExternalStore(listeners.subscribe, () => opened)
  return current && current.chat === chat ? current.worker : null
}

/** Opens the worker beside `chat` where the panel can show it, else in its own tab. */
export function openWorkerBesideChat(
  chat: string,
  worker: OrchestrationSessionWorker,
  target: RuntimeClientTarget
): void {
  const state = useAppStore.getState()
  const beside = selectWorkerChatBeside(state, worker)
  if (
    beside &&
    // The panel follows the focused chat, so another chat's worker would never show in it.
    selectFocusedChatTab(state, state.activeWorktreeId)?.entityId === chat &&
    isWorkspaceOwnedByThisWindow(beside.worktreeId, beside.executionHostId)
  ) {
    setOpened({ chat, worker })
    state.setRightSidebarTab('bot-activity')
    state.setRightSidebarOpen(true)
    return
  }
  void openOrchestrationWorker(worker, target)
}
