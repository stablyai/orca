import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { clearAgentHookCompletionCoordinator } from '../../../components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { useAppStore } from '../../../store/index'
import { resolveAgentPaneAuthorityKey } from '../../../store/slices/agent-status/pane-authority/agent-pane-authority'
import type { PendingAgentStatusEvent } from './agent-status-bridge-types'
import {
  createAgentStatusPaneRoutingIndex,
  resolvePaneKeyFromRoutingIndex
} from './agent-status-pane-routing-index'

type SnapshotSignal = {
  ready: boolean
  claimed: boolean
  promise: Promise<void>
  resolve: () => void
}

function createSignal(): SnapshotSignal {
  let resolve = (): void => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { ready: false, claimed: false, promise, resolve }
}

let current = createSignal()

export function isAgentStatusStartupSnapshotReady(): boolean {
  return current.ready
}

/** Coordinates the bridge's existing replay; it retains no agent rows. */
export function registerAgentStatusStartupSnapshot(): {
  reset: () => void
  settle: () => void
  dispose: () => void
} {
  if (current.claimed) {
    current.resolve()
    current = createSignal()
  }
  let owned = current
  owned.claimed = true
  return {
    reset: () => {
      if (current !== owned) {
        return
      }
      owned.resolve()
      owned = createSignal()
      owned.claimed = true
      current = owned
    },
    settle: () => {
      if (current !== owned) {
        return
      }
      owned.ready = true
      owned.resolve()
    },
    dispose: () => {
      if (current !== owned) {
        return
      }
      owned.resolve()
      current = createSignal()
    }
  }
}

export async function awaitAgentStatusStartupSnapshot(timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!current.ready) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      current.promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, remaining)
      })
    ])
    clearTimeout(timer)
  }
}

export function pruneMissingLocalRowsAfterReconnect(
  entries: readonly AgentStatusIpcPayload[],
  liveDuringPull: ReadonlySet<string>,
  pendingEvents: readonly PendingAgentStatusEvent[],
  burstQueue: readonly AgentStatusIpcPayload[]
): void {
  const store = useAppStore.getState()
  // Replay resolves moved panes to their owner, so the keep set must too.
  const keep = new Set([
    ...entries.map((e) => resolveAgentPaneAuthorityKey(e.paneKey)),
    ...pendingEvents.map((e) => resolveAgentPaneAuthorityKey(e.data.paneKey)),
    ...burstQueue.map((e) => resolveAgentPaneAuthorityKey(e.paneKey)),
    ...[...liveDuringPull].map(resolveAgentPaneAuthorityKey)
  ])
  const toRemove: string[] = []
  for (const [paneKey, existing] of store.agentStatusByPaneKey.entries()) {
    if (
      !keep.has(paneKey) &&
      existing.structuredHostOwned !== true &&
      chatPaneKeySessionId(paneKey) === null &&
      !existing.paneSleep &&
      existing.connectionId === null &&
      existing.observation?.origin !== 'process'
    ) {
      clearAgentHookCompletionCoordinator(paneKey)
      toRemove.push(paneKey)
    }
  }
  if (toRemove.length === 0) {
    return
  }
  store.transactAgentStatuses(() => {
    for (const paneKey of toRemove) {
      store.removeAgentStatus(paneKey)
    }
  })
}

export function loadMigrationUnsupportedSnapshotIfCurrent(isCurrent: () => boolean): void {
  void window.api.agentStatus
    .getMigrationUnsupportedSnapshot?.()
    .then((entries) => {
      const store = useAppStore.getState()
      if (!isCurrent() || !store.workspaceSessionReady) {
        return
      }
      const index = createAgentStatusPaneRoutingIndex(store)
      entries.forEach((entry) => {
        if (entry.paneKey && resolvePaneKeyFromRoutingIndex(index, entry.paneKey).exists) {
          store.setMigrationUnsupportedPty(entry)
        }
      })
    })
    .catch(() => {})
}
