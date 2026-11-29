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
 * repo's move touched, or none when any of its checkouts may have — then nothing is published, as
 * a guessed checkout would name a workspace the plugin did not ask about.
 */
export function createPluginGitChangedForwarder(input: {
  events: PluginEvents
  /** The id `workspace.list` gives a checkout; null when no path-free id exists for it. */
  resolveWorkspaceId: (worktreeId: string) => string | null
  mergeMs?: number
  schedule?: (run: () => void, ms: number) => ReturnType<typeof setTimeout>
}) {
  const mergeMs = input.mergeMs ?? PLUGIN_GIT_CHANGED_MERGE_MS
  const schedule = input.schedule ?? setTimeout
  // One timer per repo: a burst coalesces, and two repos never delay each other.
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  const forward = (event: GitChangedEvent): void => {
    if (!input.events.wantsEvent('workspace.gitChanged') || pending.has(event.repoId)) {
      return
    }
    const timer = schedule(() => {
      pending.delete(event.repoId)
      publish(event)
    }, mergeMs)
    pending.set(event.repoId, timer)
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
      for (const timer of pending.values()) {
        clearTimeout(timer)
      }
      pending.clear()
    }
  }
}

/**
 * Subscribes this process's client events, so a local repository's moves and a paired server's own
 * `gitStatusChanged` (replayed through `runtime.clientEvents.subscribe`) arrive the same way.
 */
export function watchPluginGitChanged(input: {
  runtime: { onClientEvent: (listener: (event: RuntimeClientEvent) => void) => () => void }
  events: PluginEvents
  resolveWorkspaceId: (worktreeId: string) => string | null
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
