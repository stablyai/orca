import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isRelayedThroughAny } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

/** Whether this environment was removed: it, or the paired machine that relays it (a machine's own
 *  WSL host reaches this window only through it). Undefined: a store with no removals tracked. */
export function isRemovedRuntimeEnvironmentId(
  environmentId: string,
  removedEnvironmentIds: ReadonlySet<string> | undefined
): boolean {
  return (
    removedEnvironmentIds !== undefined &&
    (removedEnvironmentIds.has(environmentId) ||
      isRelayedThroughAny(environmentId, removedEnvironmentIds))
  )
}

/** Match only explicitly removed runtime IDs; serving-local runtime stamps may never have belonged to this instance’s saved list, so absence cannot prove removal.
 *  A paired machine's own WSL host reaches this window only through it, so it goes with it. */
export function isRemovedRuntimeHostId(
  hostId: string | null | undefined,
  removedEnvironmentIds: ReadonlySet<string>
): boolean {
  const parsed = parseExecutionHostId(hostId)
  return (
    parsed?.kind === 'runtime' &&
    isRemovedRuntimeEnvironmentId(parsed.environmentId, removedEnvironmentIds)
  )
}

/** Drop removed-runtime catalog headings, preserving unchanged references. */
export function dropRuntimeHostedCatalogRows<T extends { executionHostId?: string | null }>(
  rows: readonly T[],
  removedEnvironmentIds: ReadonlySet<string>
): readonly T[] {
  const kept = rows.filter(
    (row) => !isRemovedRuntimeHostId(row.executionHostId, removedEnvironmentIds)
  )
  return kept.length === rows.length ? rows : kept
}

/** Drop removed-runtime entries from a host-keyed record, preserving identity when unchanged. */
export function omitRuntimeHostedRecordEntries<T>(
  record: Partial<Record<ExecutionHostId, T>>,
  removedEnvironmentIds: ReadonlySet<string>
): Partial<Record<ExecutionHostId, T>>
export function omitRuntimeHostedRecordEntries<T>(
  record: Partial<Record<ExecutionHostId, T>> | undefined,
  removedEnvironmentIds: ReadonlySet<string>
): Partial<Record<ExecutionHostId, T>> | undefined
export function omitRuntimeHostedRecordEntries<T>(
  record: Partial<Record<ExecutionHostId, T>> | undefined,
  removedEnvironmentIds: ReadonlySet<string>
): Partial<Record<ExecutionHostId, T>> | undefined {
  if (!record) {
    return record
  }
  // By key, so a removed machine's relayed WSL hosts go too, not only the ids removed outright.
  const removedKeys = Object.keys(record).filter((hostId) =>
    isRemovedRuntimeHostId(hostId, removedEnvironmentIds)
  )
  if (removedKeys.length === 0) {
    return record
  }
  const next = { ...record }
  for (const hostId of removedKeys) {
    Reflect.deleteProperty(next, hostId)
  }
  return next
}
