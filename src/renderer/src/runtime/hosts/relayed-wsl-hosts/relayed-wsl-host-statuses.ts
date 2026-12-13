// Each relayed WSL host's own status, read through its paired machine whenever that machine's host
// list is read again, plus every answer a call's own status probe gets: never on a timer of its
// own. Its OS, capabilities, version and runtime are the host's.
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  followableRelayedWslHostIds,
  relayedWslHostOf
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import {
  runtimeCompatibilityChecks,
  subscribeRuntimeCompatibilityStatus
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'

const STATUS_TIMEOUT_MS = 10_000

export type RelayedWslHostStatusStore = {
  statusIds: () => Iterable<string>
  publish: (environmentId: string, status: RuntimeStatus) => void
  clear: (environmentId: string) => void
  machineConnected: (pairedEnvironmentId: string) => boolean
}

/** Reads every loadable listed host's status; a host no longer listed loses its entry. A failed read
 *  keeps the last answer, since its machine's listing already says whether the host is reachable.
 *  A host its machine stopped idle is never read: the read would wake it, and its listing already
 *  says it sleeps. */
export async function syncRelayedWslHostStatuses(
  views: readonly RelayedWslHostView[],
  store: RelayedWslHostStatusStore,
  readStatus: (environmentId: string) => Promise<RuntimeStatus | null> = readRelayedStatus,
  machineId?: string
): Promise<void> {
  const listed = new Set(views.map((view) => view.environmentId))
  for (const id of store.statusIds()) {
    if (parseRelayedWslHostEnvironmentId(id) && !listed.has(id)) {
      store.clear(id)
    }
  }
  await Promise.all(
    followableRelayedWslHostIds(
      machineId === undefined
        ? views
        : views.filter((view) => view.pairedEnvironmentId === machineId)
    ).map(async (environmentId) => {
      const status = await readStatus(environmentId).catch(() => null)
      if (status) {
        store.publish(environmentId, status)
      }
    })
  )
}

type StatusState = Pick<
  AppState,
  'runtimeStatusByEnvironmentId' | 'setRuntimeEnvironmentStatus' | 'clearRuntimeEnvironmentStatus'
>

/** A store's host statuses, where a relayed host's entry sits beside its machine's. Injected at
 *  startup: the store itself reaches this module through its catalog loads. */
export function relayedWslHostStatusStoreOf(state: () => StatusState): RelayedWslHostStatusStore {
  return {
    statusIds: () => state().runtimeStatusByEnvironmentId.keys(),
    publish: (environmentId, status) =>
      state().setRuntimeEnvironmentStatus(environmentId, { status, checkedAt: Date.now() }),
    clear: (environmentId) => state().clearRuntimeEnvironmentStatus(environmentId),
    machineConnected: (pairedEnvironmentId) => isRelayedWslMachineLive(state(), pairedEnvironmentId)
  }
}

/** Whether this window is in contact with a relayed host's paired machine now. */
export function isRelayedWslMachineLive(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  pairedEnvironmentId: string
): boolean {
  return (
    runtimeHostContactForEntry(
      runtimeHostStatusEntry(state.runtimeStatusByEnvironmentId, pairedEnvironmentId)
    ).verdict === 'live'
  )
}

/** Publishes each status a call's compatibility probe reads from a listed relayed host, so a
 *  restarted host's new runtime reaches the store before the next host-list read. */
export function publishProbedRelayedWslHostStatuses(store: RelayedWslHostStatusStore): () => void {
  return subscribeRuntimeCompatibilityStatus((environmentId) => {
    const status = runtimeCompatibilityChecks.get(environmentId)?.status
    if (status && relayedWslHostOf(toRuntimeExecutionHostId(environmentId))) {
      store.publish(environmentId, status)
    }
  })
}

async function readRelayedStatus(environmentId: string): Promise<RuntimeStatus | null> {
  const response = await window.api.runtimeEnvironments.call({
    selector: environmentId,
    method: 'status.get',
    timeoutMs: STATUS_TIMEOUT_MS,
    background: true
  })
  return response.ok && isRuntimeStatus(response.result) ? response.result : null
}

// The paired machine relays the host's answer unchecked; one without a runtime id is no status.
function isRuntimeStatus(value: unknown): value is RuntimeStatus {
  return (
    typeof value === 'object' &&
    value !== null &&
    'runtimeId' in value &&
    typeof value.runtimeId === 'string'
  )
}
