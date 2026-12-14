import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { clearAgentHookCompletionCoordinator } from '../../../components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { useAppStore } from '../../../store/index'
import { removePaneKeys } from '../../../store/slices/agent-status/pane-authority/agent-status-pane-keyed-records'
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
  const keep = new Set([
    ...entries.map((e) => e.paneKey),
    ...pendingEvents.map((e) => e.data.paneKey),
    ...burstQueue.map((e) => e.paneKey),
    ...liveDuringPull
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
  const removeSet = new Set(toRemove)
  useAppStore.setState((s) => ({
    agentStatusByPaneKey: removePaneKeys(s.agentStatusByPaneKey, removeSet),
    agentLaunchConfigByPaneKey: removePaneKeys(s.agentLaunchConfigByPaneKey, removeSet),
    acknowledgedAgentsByPaneKey: removePaneKeys(s.acknowledgedAgentsByPaneKey, removeSet),
    activityClearedAtByPaneKey: removePaneKeys(s.activityClearedAtByPaneKey, removeSet),
    manuallyUnreadTurnsByPaneKey: removePaneKeys(s.manuallyUnreadTurnsByPaneKey, removeSet),
    agentStatusEpoch: s.agentStatusEpoch + 1,
    sortEpoch: s.sortEpoch + 1
  }))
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
