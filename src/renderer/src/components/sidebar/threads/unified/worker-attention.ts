import {
  hasUnsettledOrchestrationDispatch,
  isRestoredLineage,
  type AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import { shallow } from '@/store/shallow'
import type { AgentPaneThread } from '../../../activity/threads/activity-thread-types'
import type { SidebarThread } from '../thread-record'

const decorated = new WeakMap<SidebarThread, SidebarThread>()

export function withWaitingWorkers(
  thread: SidebarThread,
  workers: readonly AgentPaneThread[]
): SidebarThread {
  const previous = decorated.get(thread)
  if (previous && shallow(previous.waitingWorkers, workers)) {
    return previous
  }
  const row = { ...thread, waitingWorkers: workers }
  decorated.set(thread, row)
  return row
}

/** A pending approval can arrive before its worker pane. Keep it on the coordinator either way. */
export function workerAttention(
  all: readonly AgentPaneThread[],
  roots: readonly SidebarThread[],
  runtime: Readonly<Record<string, AgentStatusOrchestrationContext>>
) {
  const contexts = new Map(Object.entries(runtime))
  for (const thread of all) {
    const context = thread.currentAgentEntry?.orchestration ?? thread.paneEntry?.orchestration
    if (context && !contexts.has(thread.paneKey)) {
      contexts.set(thread.paneKey, context)
    }
  }
  const waiting = new Map<string, AgentPaneThread[]>()
  const unowned: SidebarThread[] = []
  if (!contexts.size) {
    return { waiting, unowned }
  }
  const byKey = new Map(all.map((thread) => [thread.paneKey, thread]))
  const listed = new Set(roots.map((thread) => thread.paneKey))
  const handles = new Map<string, string | undefined>()
  for (const thread of all) {
    const handle =
      thread.currentAgentEntry?.terminalHandle ??
      thread.paneEntry?.terminalHandle ??
      thread.latestEvent?.entry.terminalHandle
    if (handle) {
      handles.set(handle, handles.has(handle) ? undefined : thread.paneKey)
    }
  }
  function coordinator(key: string): string | undefined {
    const seen = new Set<string>()
    let current: string | undefined = key
    while (current && !seen.has(current)) {
      if (listed.has(current)) {
        return current
      }
      seen.add(current)
      const context: AgentStatusOrchestrationContext | undefined = contexts.get(current)
      if (!context || isRestoredLineage(context) || !hasUnsettledOrchestrationDispatch(context)) {
        break
      }
      const parent = context.parentPaneKey
      current =
        parent && (listed.has(parent) || contexts.has(parent))
          ? parent
          : (handles.get(context.parentTerminalHandle ?? '') ??
            handles.get(context.coordinatorHandle ?? ''))
    }
    return undefined
  }
  for (const [key, context] of contexts) {
    if (isRestoredLineage(context) || !hasUnsettledOrchestrationDispatch(context)) {
      continue
    }
    const worker = byKey.get(key)
    const state = worker?.currentAgentState
    if (
      state !== 'waiting' &&
      state !== 'blocked' &&
      !context.attention?.categories.some((kind) => kind === 'approval' || kind === 'input')
    ) {
      continue
    }
    const parent = coordinator(key)
    if (!parent) {
      if (worker && !worker.worktree.isArchived && !worker.worktree.botOwner) {
        unowned.push(withWaitingWorkers(worker, []))
      }
      continue
    }
    const workers = waiting.get(parent) ?? []
    if (worker && worker.paneKey !== parent) {
      workers.push(worker)
    }
    waiting.set(parent, workers)
  }
  return { waiting, unowned }
}
