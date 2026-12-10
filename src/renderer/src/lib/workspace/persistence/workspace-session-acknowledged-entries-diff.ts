import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type {
  WorkspaceSessionEntriesDiff,
  WorkspaceSessionFieldEntries
} from './workspace-session-acknowledged-entries'

function sameValue(previous: unknown, next: unknown): boolean {
  return previous === next || structuralValuesEqual(previous, next)
}

export type KeyedDiffHostState = {
  byHost: Map<ExecutionHostId, Map<string, unknown>>
  unsettled: Map<ExecutionHostId, Map<string, Set<string>>>
  owned: WeakSet<Record<string, unknown>>
  getGeneration: () => number
  unsettle: () => void
}

/** Diff scoped keyed entries, removals, and global fields against one host's acknowledged baseline. */
export function diffAcknowledgedEntries(
  state: KeyedDiffHostState,
  hostId: ExecutionHostId,
  fieldEntries: WorkspaceSessionFieldEntries,
  removals?: Readonly<Record<string, readonly string[]>>,
  globalFields?: WorkspaceSessionPatch
): WorkspaceSessionEntriesDiff | null {
  const acknowledged = state.byHost.get(hostId)
  const generation = state.getGeneration()
  const patch: WorkspaceSessionEntriesPatch = { fields: {}, entries: {} }
  let hasResentKeys = false
  const sentFields: { field: string; value: unknown; hadPrevious: boolean; previous: unknown }[] =
    []
  let recordGlobals: WorkspaceSessionFieldEntries | null = null
  let recordGlobalRemovals: Record<string, string[]> | null = null
  if (globalFields) {
    const globals: Record<string, unknown> = globalFields
    for (const field of Object.keys(globalFields)) {
      const value = globals[field]
      const hadPrevious = Boolean(acknowledged?.has(field))
      const previous = acknowledged?.get(field)
      if (
        ORCA_LAYOUT_OWNER_IS_MAIN &&
        isWorkspaceSessionRecord(value) &&
        isWorkspaceSessionRecord(previous)
      ) {
        // Match the whole diff: a record main holds travels as changed keys, not a whole value.
        ;(recordGlobals ??= {})[field] = value
        ;(recordGlobalRemovals ??= {})[field] = Object.keys(previous).filter(
          (key) => !Object.hasOwn(value, key)
        )
        continue
      }
      if (!hadPrevious || !sameValue(previous, value)) {
        Reflect.set(patch.fields, field, value)
        sentFields.push({ field, value, hadPrevious, previous })
      }
    }
  }
  const sent: {
    field: string
    set: Record<string, unknown>
    remove: string[]
    previous: Record<string, unknown> | undefined
    resend?: Set<string>
  }[] = []
  const allEntries = recordGlobals ? { ...fieldEntries, ...recordGlobals } : fieldEntries
  const allRemovals = recordGlobals ? { ...removals, ...recordGlobalRemovals } : removals
  const entryFields = allRemovals
    ? new Set([...Object.keys(allEntries), ...Object.keys(allRemovals)])
    : Object.keys(allEntries)
  for (const field of entryFields) {
    const rawPrevious = acknowledged?.get(field)
    const allowImplicitEmpty =
      rawPrevious === undefined &&
      field === 'lastVisitedAtByWorktreeId' &&
      (allRemovals?.[field]?.length ?? 0) === 0
    if (!allowImplicitEmpty && !isWorkspaceSessionRecord(rawPrevious)) {
      return null
    }
    const previousRecord = isWorkspaceSessionRecord(rawPrevious) ? rawPrevious : undefined
    const previous: Record<string, unknown> = previousRecord ?? {}
    const values = allEntries[field] ?? {}
    const set: Record<string, unknown> = {}
    let changed = false
    const resend = state.unsettled.get(hostId)?.get(field)
    for (const [key, entry] of Object.entries(values)) {
      const isResent = Boolean(resend?.has(key))
      if (!Object.hasOwn(previous, key) || isResent || !sameValue(previous[key], entry)) {
        set[key] = entry
        changed = true
        if (isResent) {
          hasResentKeys = true
        }
      }
    }
    const remove: string[] = []
    for (const key of allRemovals?.[field] ?? []) {
      if (Object.hasOwn(previous, key) && !Object.hasOwn(set, key)) {
        remove.push(key)
      }
    }
    if (changed || remove.length > 0) {
      Reflect.set(patch.entries, field, { set, remove })
      sent.push({ field, set, remove, previous: previousRecord, resend })
    }
  }
  return {
    patch,
    ...(hasResentKeys ? { hasResentKeys } : {}),
    acknowledge: () => {
      if (generation !== state.getGeneration()) {
        return
      }
      let host = state.byHost.get(hostId)
      if (!host && (sentFields.length > 0 || sent.length > 0)) {
        host = new Map()
        state.byHost.set(hostId, host)
      }
      if (!host) {
        return
      }
      const unsettled = state.unsettled.get(hostId)
      for (const { field, value, hadPrevious, previous } of sentFields) {
        if (hadPrevious && host.get(field) !== previous) {
          host.delete(field)
          unsettled?.delete(field)
          state.unsettle()
          continue
        }
        host.set(field, value)
        unsettled?.delete(field)
      }
      for (const { field, set, remove, previous, resend } of sent) {
        if (host.get(field) !== previous) {
          host.delete(field)
          unsettled?.delete(field)
          state.unsettle()
          continue
        }
        const owned = previous && state.owned.has(previous) ? previous : { ...previous }
        state.owned.add(owned)
        host.set(field, owned)
        for (const key of remove) {
          delete owned[key]
        }
        Object.assign(owned, set)
        if (resend && unsettled?.get(field) === resend) {
          for (const key of [...Object.keys(set), ...remove]) {
            resend.delete(key)
          }
          if (resend.size === 0) {
            unsettled.delete(field)
          }
        }
      }
    }
  }
}
