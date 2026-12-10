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
  if (globalFields) {
    const globals: Record<string, unknown> = globalFields
    for (const field of Object.keys(globalFields)) {
      const value = globals[field]
      const hadPrevious = Boolean(acknowledged?.has(field))
      const previous = acknowledged?.get(field)
      // A record main already holds goes as entries, as the whole diff sends it.
      if (
        ORCA_LAYOUT_OWNER_IS_MAIN &&
        isWorkspaceSessionRecord(value) &&
        isWorkspaceSessionRecord(previous)
      ) {
        const removed = Object.keys(previous).filter((key) => !Object.hasOwn(value, key))
        fieldEntries = { ...fieldEntries, [field]: { ...fieldEntries[field], ...value } }
        removals = { ...removals, [field]: [...(removals?.[field] ?? []), ...removed] }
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
  const entryFields = removals
    ? new Set([...Object.keys(fieldEntries), ...Object.keys(removals)])
    : Object.keys(fieldEntries)
  for (const field of entryFields) {
    const rawPrevious = acknowledged?.get(field)
    const allowImplicitEmpty =
      rawPrevious === undefined &&
      field === 'lastVisitedAtByWorktreeId' &&
      (removals?.[field]?.length ?? 0) === 0
    if (!allowImplicitEmpty && !isWorkspaceSessionRecord(rawPrevious)) {
      return null
    }
    const previousRecord = isWorkspaceSessionRecord(rawPrevious) ? rawPrevious : undefined
    const previous: Record<string, unknown> = previousRecord ?? {}
    const values = fieldEntries[field] ?? {}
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
    if (!previousRecord && ORCA_LAYOUT_OWNER_IS_MAIN) {
      // Main holds none of this field: it goes whole, as the whole diff sends an unacknowledged field.
      if (changed) {
        Reflect.set(patch.fields, field, set)
        sentFields.push({ field, value: set, hadPrevious: false, previous: undefined })
      }
      continue
    }
    const remove: string[] = []
    for (const key of removals?.[field] ?? []) {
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
