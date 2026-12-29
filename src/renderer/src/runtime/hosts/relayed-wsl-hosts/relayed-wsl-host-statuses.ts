// Each relayed WSL host's own status, read through its paired machine when that machine's host list
// is read again, plus every answer a call's own status probe gets: never on a timer of its own.
// Its OS, capabilities, version and runtime are the host's.
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  isFollowableRelayedWslHost,
  relayedWslHostOf
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import {
  RUNTIME_CAPABILITY_STATUS_TTL_MS,
  runtimeCompatibilityChecks,
  subscribeRuntimeCompatibilityStatus
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'

const STATUS_TIMEOUT_MS = 10_000

export type RelayedWslHostStatusStore = {
  statusIds: () => Iterable<string>
  /** Whether the host's entry holds an answer now: none once cleared or recorded unreachable. */
  answered: (environmentId: string) => boolean
  publish: (environmentId: string, status: RuntimeStatus) => void
  clear: (environmentId: string) => void
  machineConnected: (pairedEnvironmentId: string) => boolean
}

type StatusRead = {
  read: Promise<RuntimeStatus | null>
  /** Null until it answers. */
  answeredAt: number | null
}

// Kept with the store each answer is published to, so a read is only ever shared within it.
const readsByStore = new WeakMap<RelayedWslHostStatusStore, Map<string, StatusRead>>()

/** Reads every loadable listed host's status; a host no longer listed loses its entry. A failed read
 *  keeps the last answer, since its machine's listing already says whether the host is reachable.
 *  A host its machine stopped idle is never read: the read would wake it, and its listing already
 *  says it sleeps.
 *  A launch runs several all-host catalog loads in a row and each reads the list, so a host that
 *  stayed followable shares the read already out for it, or its answer while a call's own probe
 *  would still trust one. A `fresh` list was read because something changed, and always reads the
 *  host again. */
export async function syncRelayedWslHostStatuses(
  views: readonly RelayedWslHostView[],
  store: RelayedWslHostStatusStore,
  readStatus: (environmentId: string) => Promise<RuntimeStatus | null> = readRelayedStatus,
  options: { machineId?: string; fresh?: boolean } = {}
): Promise<void> {
  const listed = new Set(views.map((view) => view.environmentId))
  for (const id of store.statusIds()) {
    if (parseRelayedWslHostEnvironmentId(id) && !listed.has(id)) {
      store.clear(id)
    }
  }
  const reads = readsByStore.get(store) ?? new Map<string, StatusRead>()
  readsByStore.set(store, reads)
  const followable = views.filter(isFollowableRelayedWslHost)
  // A host that stopped being followable may come back restarted: its read says nothing of it then.
  const followed = new Set(followable.map((view) => view.environmentId))
  for (const id of reads.keys()) {
    if (!followed.has(id)) {
      reads.delete(id)
    }
  }
  await Promise.all(
    followable
      .filter(
        (view) => options.machineId === undefined || view.pairedEnvironmentId === options.machineId
      )
      .map(async ({ environmentId }) => {
        const last = reads.get(environmentId)
        if (
          !options.fresh &&
          last &&
          (last.answeredAt === null ||
            (Date.now() - last.answeredAt < RUNTIME_CAPABILITY_STATUS_TTL_MS &&
              store.answered(environmentId) &&
              // A new answer is what clears a call's failed probe.
              runtimeCompatibilityChecks.get(environmentId)?.failedAt == null))
        ) {
          // Published by the load that sent it.
          await last.read
          return
        }
        const next: StatusRead = {
          read: readStatus(environmentId).catch(() => null),
          answeredAt: null
        }
        reads.set(environmentId, next)
        const status = await next.read
        // A read sent since, or the host no longer being followed, outdates this answer.
        if (reads.get(environmentId) !== next) {
          return
        }
        if (status) {
          next.answeredAt = Date.now()
          store.publish(environmentId, status)
        } else {
          // A failed read is not an answer: the next list read asks again.
          reads.delete(environmentId)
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
    answered: (environmentId) =>
      Boolean(state().runtimeStatusByEnvironmentId.get(environmentId)?.status),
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
  // A probe that settles late notifies again with the answer the cache already holds.
  const seen = new WeakSet<RuntimeStatus>()
  return subscribeRuntimeCompatibilityStatus((environmentId) => {
    const status = runtimeCompatibilityChecks.get(environmentId)?.status
    if (!status) {
      return
    }
    const isNew = !seen.has(status)
    seen.add(status)
    if (relayedWslHostOf(toRuntimeExecutionHostId(environmentId))) {
      // The newest answer: a list's read still out for the host must not replace it.
      const reads = readsByStore.get(store)
      if (isNew && reads?.has(environmentId)) {
        reads.set(environmentId, { read: Promise.resolve(status), answeredAt: Date.now() })
      }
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
