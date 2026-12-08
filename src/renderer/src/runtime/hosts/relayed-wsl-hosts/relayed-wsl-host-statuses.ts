// Each relayed WSL host's own status, read through its paired machine whenever that machine's
// host list is read again (never on a timer), so its OS, capabilities and version are the host's.
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { loadableRelayedWslHostIds } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { useAppStore } from '@/store/index'

const STATUS_TIMEOUT_MS = 10_000

export type RelayedWslHostStatusStore = {
  statusIds: () => Iterable<string>
  publish: (environmentId: string, status: RuntimeStatus) => void
  clear: (environmentId: string) => void
}

/** Reads every loadable listed host's status; a host no longer listed loses its entry. A failed read
 *  keeps the last answer, since its machine's listing already says whether the host is reachable. */
export async function syncRelayedWslHostStatuses(
  views: readonly RelayedWslHostView[],
  store: RelayedWslHostStatusStore,
  readStatus: (environmentId: string) => Promise<RuntimeStatus | null> = readRelayedStatus
): Promise<void> {
  const listed = new Set(views.map((view) => view.environmentId))
  for (const id of store.statusIds()) {
    if (parseRelayedWslHostEnvironmentId(id) && !listed.has(id)) {
      store.clear(id)
    }
  }
  await Promise.all(
    loadableRelayedWslHostIds(views).map(async (environmentId) => {
      const status = await readStatus(environmentId).catch(() => null)
      if (status) {
        store.publish(environmentId, status)
      }
    })
  )
}

/** The app store's host statuses, where a relayed host's entry sits beside its machine's. */
export function appRelayedWslHostStatusStore(): RelayedWslHostStatusStore {
  const state = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()
  return {
    statusIds: () => state().runtimeStatusByEnvironmentId.keys(),
    publish: (environmentId, status) =>
      state().setRuntimeEnvironmentStatus(environmentId, { status, checkedAt: Date.now() }),
    clear: (environmentId) => state().clearRuntimeEnvironmentStatus(environmentId)
  }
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
