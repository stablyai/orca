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

type Runtime = Readonly<Record<string, AgentStatusOrchestrationContext>>

export function workerContext(thread: AgentPaneThread) {
  return thread.currentAgentEntry?.orchestration ?? thread.paneEntry?.orchestration
}

function needsAttention(
  context: AgentStatusOrchestrationContext | undefined,
  worker?: AgentPaneThread
) {
  return (
    !!context &&
    !isRestoredLineage(context) &&
    hasUnsettledOrchestrationDispatch(context) &&
    (worker?.currentAgentState === 'waiting' ||
      worker?.currentAgentState === 'blocked' ||
      context.attention?.categories.some((kind) => kind === 'approval' || kind === 'input'))
  )
}

/** A pending approval can arrive before its worker pane. */
export function indexWorkers(runtime: Runtime, workers: readonly AgentPaneThread[]) {
  const contexts = new Map(Object.entries(runtime))
  const pending = new Map<string, AgentPaneThread | undefined>()
  for (const [key, context] of contexts) {
    if (needsAttention(context)) {
      pending.set(key, undefined)
    }
  }
  for (const worker of workers) {
    const key = worker.paneKey
    const context = contexts.get(key) ?? workerContext(worker)
    if (context) {
      contexts.set(key, context)
      if (needsAttention(context, worker)) {
        pending.set(key, worker)
      }
    }
  }
  return { contexts, pending }
}

type Workers = ReturnType<typeof indexWorkers>

export function updateWorker(index: Workers, worker: AgentPaneThread, previous: Workers): Workers {
  const key = worker.paneKey
  const needs = needsAttention(index.contexts.get(key), worker)
  if (!needs && !index.pending.has(key)) {
    return index
  }
  const pending = index === previous ? new Map(index.pending) : index.pending
  if (needs) {
    pending.set(key, worker)
  } else {
    pending.delete(key)
  }
  return { contexts: index.contexts, pending }
}

export function workerAttention(
  handles: ReadonlyMap<string, string | undefined>,
  { contexts, pending }: Workers,
  listed: (key: string) => boolean
) {
  const waiting = new Map<string, AgentPaneThread[]>()
  const unowned: SidebarThread[] = []
  if (!pending.size) {
    return { waiting, unowned }
  }
  const resolved = new Map<string, string | undefined>()
  function coordinator(key: string): string | undefined {
    const seen = new Set<string>()
    let current: string | undefined = key
    while (current && !seen.has(current)) {
      if (resolved.has(current)) {
        current = resolved.get(current)
        break
      }
      if (listed(current)) {
        break
      }
      seen.add(current)
      const context: AgentStatusOrchestrationContext | undefined = contexts.get(current)
      if (!context || isRestoredLineage(context) || !hasUnsettledOrchestrationDispatch(context)) {
        current = undefined
        break
      }
      const parent = context.parentPaneKey
      current =
        parent && (listed(parent) || contexts.has(parent))
          ? parent
          : (handles.get(context.parentTerminalHandle ?? '') ??
            handles.get(context.coordinatorHandle ?? ''))
    }
    const owner = current && !seen.has(current) ? current : undefined
    for (const visited of seen) {
      resolved.set(visited, owner)
    }
    return owner
  }
  for (const [key, worker] of pending) {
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

const noThreads: readonly SidebarThread[] = []

export function combineListedThreads(
  attention: ReturnType<typeof workerAttention> | null,
  running: readonly SidebarThread[],
  openThreads: readonly SidebarThread[],
  isBotWorkspace: (worktree: SidebarThread['worktree']) => boolean
): readonly SidebarThread[] {
  if (!attention) {
    return noThreads
  }
  if (!running.length && !attention.unowned.length && !attention.waiting.size) {
    return openThreads
  }
  return [
    ...openThreads,
    ...running,
    ...attention.unowned.filter((thread) => !isBotWorkspace(thread.worktree))
  ].map((thread) => {
    const workers = attention.waiting.get(thread.paneKey)
    return workers ? withWaitingWorkers(thread, workers) : thread
  })
}
