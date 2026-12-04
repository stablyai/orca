import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { teammateViewStatusEntry } from '@/runtime/hosts/teammate-views/teammate-view-environment'

export type RuntimeStatuses = ReadonlyMap<string, RuntimeEnvironmentStatus>

export type RuntimeStatusChange = {
  ids: ReadonlySet<string>
  added: readonly string[]
  deleted: ReadonlySet<string>
}

/** A host's entry. A view of a teammate's workspace has none, and reads as the status its entry probed. */
export function runtimeHostStatusEntry(
  statuses: RuntimeStatuses | undefined,
  environmentId: string
): RuntimeEnvironmentStatus | undefined
export function runtimeHostStatusEntry<Status>(
  statuses: ReadonlyMap<string, { status: Status | null }> | undefined,
  environmentId: string
): { status: Status | RuntimeStatus | null } | undefined
export function runtimeHostStatusEntry(
  statuses: ReadonlyMap<string, { status: unknown }> | undefined,
  environmentId: string
): { status: unknown } | undefined {
  return statuses?.get(environmentId) ?? teammateViewStatusEntry(environmentId)
}

export function diffStatuses(
  previous: RuntimeStatuses | undefined,
  next: RuntimeStatuses
): RuntimeStatusChange {
  const ids = new Set<string>()
  const added: string[] = []
  const deleted = new Set<string>()
  for (const [environmentId, entry] of next) {
    if (!previous?.has(environmentId)) {
      added.push(environmentId)
      ids.add(environmentId)
    } else if (previous.get(environmentId) !== entry) {
      ids.add(environmentId)
    }
  }
  for (const environmentId of previous?.keys() ?? []) {
    if (!next.has(environmentId)) {
      deleted.add(environmentId)
      ids.add(environmentId)
    }
  }
  return { ids, added, deleted }
}
