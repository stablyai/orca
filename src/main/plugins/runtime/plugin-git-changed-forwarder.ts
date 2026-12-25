import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'

/** One repo's burst of index/HEAD/ref moves lands as one event, so a panel refetches once. */
export const PLUGIN_GIT_CHANGED_MERGE_MS = 300

type PluginEvents = {
  emitEvent(event: PluginEventName, payload: unknown): void
  /** Whether any approved worker or open panel listens, so unheard events cost nothing. */
  wantsEvent(event: PluginEventName): boolean
}

type GitChangedEvent = Extract<RuntimeClientEvent, { type: 'gitStatusChanged' }>

/**
 * `workspace.gitChanged` (plan DP-20261129-09 REQ-003, REQ-009): the runtime's own
 * `gitStatusChanged` signal, mapped to the ids a plugin knows. The signal names the checkouts a
 * repo's move touched, or none when any of its checkouts may have — then every checkout the
 * catalog listed for that repo is notified, a superset rather than a guess.
 */
export function createPluginGitChangedForwarder(input: {
  events: PluginEvents
  /** The id `workspace.list` gives a checkout; null when no path-free id exists for it. */
  resolveWorkspaceId: (worktreeId: string) => string | null
  /** Every listed checkout id of a local repo, for a move the producer could not attribute. */
  resolveRepoWorktreeIds?: (repoId: string) => string[] | null
  mergeMs?: number
  schedule?: (run: () => void, ms: number) => ReturnType<typeof setTimeout>
}) {
  const mergeMs = input.mergeMs ?? PLUGIN_GIT_CHANGED_MERGE_MS
  const schedule = input.schedule ?? setTimeout
  // One timer per repo: a burst coalesces, and two repos never delay each other. Its entry collects
  // the checkouts of every event in the window, so a second flush inside it is never dropped.
  const pending = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; worktreeIds: Set<string> }
  >()
  const forward = (event: GitChangedEvent): void => {
    if (!input.events.wantsEvent('workspace.gitChanged')) {
      return
    }
    // An unscoped event names no checkout: list the repo's own, so the change still reaches them.
    const ids = event.worktreeIds ?? input.resolveRepoWorktreeIds?.(event.repoId) ?? []
    if (ids.length === 0) {
      return
    }
    const existing = pending.get(event.repoId)
    if (existing) {
      for (const worktreeId of ids) {
        existing.worktreeIds.add(worktreeId)
      }
      return
    }
    const worktreeIds = new Set(ids)
    const timer = schedule(() => {
      pending.delete(event.repoId)
      publish({ type: 'gitStatusChanged', repoId: event.repoId, worktreeIds: [...worktreeIds] })
    }, mergeMs)
    pending.set(event.repoId, { timer, worktreeIds })
  }
  const publish = (event: GitChangedEvent): void => {
    if (!input.events.wantsEvent('workspace.gitChanged')) {
      return
    }
    for (const worktreeId of event.worktreeIds ?? []) {
      const workspaceId = input.resolveWorkspaceId(worktreeId)
      if (workspaceId) {
        // The raw checkout id stays out: it can embed a path, and frames hear this event too.
        input.events.emitEvent('workspace.gitChanged', { workspaceId, repoId: event.repoId })
      }
    }
  }
  return {
    forward,
    dispose(): void {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer)
      }
      pending.clear()
    }
  }
}

/**
 * Subscribes this process's local client events, so this machine's repository moves reach plugins.
 * A paired server's own `gitStatusChanged` does not arrive here: the paired observer classifies
 * only catalog/agent events today, so a paired workspace stays unrefreshed until a follow-up
 * bridges that subscription (the event's checkout ids also need server → identity mapping).
 */
export function watchPluginGitChanged(input: {
  runtime: { onClientEvent: (listener: (event: RuntimeClientEvent) => void) => () => void }
  events: PluginEvents
  resolveWorkspaceId: (worktreeId: string) => string | null
  resolveRepoWorktreeIds?: (repoId: string) => string[] | null
}): () => void {
  const forwarder = createPluginGitChangedForwarder(input)
  const stop = input.runtime.onClientEvent((event) => {
    if (event.type === 'gitStatusChanged') {
      forwarder.forward(event)
    }
  })
  return () => {
    stop()
    forwarder.dispose()
  }
}
