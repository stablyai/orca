import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { WorkspaceSessionEntriesPatch } from '../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import { runtimePassThroughTouched } from '../../shared/workspace-layout/persistence/runtime-pass-through-touched'
import type { TouchedSessionRecords } from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import type { ShutdownReconnectFacts } from '../runtime/terminal/recovery/shutdown-reconnect-facts'

export type ReconnectFactsFor = (
  session: WorkspaceSessionState,
  partition: ExecutionHostId
) => ShutdownReconnectFacts

export const RECONNECT_FACT_FIELDS = [
  'activeWorktreeIdsOnShutdown',
  'remoteSessionIdsByTabId',
  'activeConnectionIdsAtShutdown'
] as const satisfies readonly (keyof ShutdownReconnectFacts)[]

export function withReconnectFacts<T extends WorkspaceSessionPatch>(
  session: T,
  facts: ShutdownReconnectFacts,
  fields: readonly (keyof ShutdownReconnectFacts)[],
  clearMissing = false
): T {
  const next: T = { ...session }
  for (const field of fields) {
    if (facts[field] === undefined) {
      if (clearMissing) {
        Object.assign(next, { [field]: undefined })
      } else {
        delete next[field]
      }
    } else {
      Object.assign(next, { [field]: facts[field] })
    }
  }
  return next
}

/** Reconcile activeConnectionIdsAtShutdown on pass-through runtime partitions when present (#71865). */
export function withRuntimePartitionReconnectFacts<T extends WorkspaceSessionPatch>(
  stored: WorkspaceSessionState,
  incoming: T,
  partition: ExecutionHostId,
  reconnectFacts: ReconnectFactsFor | undefined,
  clearMissing: boolean
): T {
  if (!reconnectFacts || !Object.hasOwn(incoming, 'activeConnectionIdsAtShutdown')) {
    return incoming
  }
  return withReconnectFacts(
    incoming,
    reconnectFacts({ ...stored, ...incoming }, partition),
    ['activeConnectionIdsAtShutdown'],
    clearMissing
  )
}

/** Pass-through runtime save with main-authoritative reconnect filtering (#71865). */
export function runtimePassThroughSave(
  stored: WorkspaceSessionState,
  save: WorkspaceSessionState,
  partition: ExecutionHostId,
  reconnectFacts: ReconnectFactsFor | undefined
): { session: WorkspaceSessionState; touched: TouchedSessionRecords | null } {
  const session = withRuntimePartitionReconnectFacts(stored, save, partition, reconnectFacts, false)
  return { session, touched: runtimePassThroughTouched(stored, session, undefined, true) }
}

/** Pass-through runtime patch with main-authoritative reconnect filtering (#71865). */
export function runtimePassThroughPatch(
  stored: WorkspaceSessionState,
  patch: WorkspaceSessionPatch,
  partition: ExecutionHostId,
  reconnectFacts: ReconnectFactsFor | undefined,
  entries?: WorkspaceSessionEntriesPatch
): { patch: WorkspaceSessionPatch; touched: TouchedSessionRecords | null } {
  const nextPatch = withRuntimePartitionReconnectFacts(
    stored,
    patch,
    partition,
    reconnectFacts,
    true
  )
  return { patch: nextPatch, touched: runtimePassThroughTouched(stored, nextPatch, entries) }
}

/** Replace only reconnect fields actually present in an incremental patch, clearing removed ones (#71865). */
export function withPatchReconnectFacts(
  stored: WorkspaceSessionState,
  patch: WorkspaceSessionPatch,
  result: WorkspaceSessionPatch,
  partition: ExecutionHostId,
  reconnectFacts: ReconnectFactsFor | undefined
): WorkspaceSessionPatch {
  if (!reconnectFacts) {
    return result
  }
  const carried = RECONNECT_FACT_FIELDS.filter((field) => Object.hasOwn(patch, field))
  if (carried.length === 0) {
    return result
  }
  return withReconnectFacts(
    result,
    reconnectFacts({ ...stored, ...result }, partition),
    carried,
    true
  )
}
