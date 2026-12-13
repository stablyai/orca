import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import {
  EMPTY_WORKSPACE_SESSION_RECORD_FIELDS,
  type WorkspaceSessionEntriesPatch
} from '../../../../../shared/workspace-session/workspace-session-entries-patch'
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

export function seedAcknowledgedHostBaseline(session: WorkspaceSessionPatch): Map<string, unknown> {
  const baseline: Record<string, unknown> = { ...getDefaultWorkspaceSession(), ...session }
  const host = new Map<string, unknown>()
  for (const [field, value] of Object.entries(baseline)) {
    if (value !== undefined) {
      host.set(field, value)
    }
  }
  for (const field of EMPTY_WORKSPACE_SESSION_RECORD_FIELDS) {
    if (!host.has(field)) {
      host.set(field, {})
    }
  }
  return host
}

export type DrawnChatLabelPatch = {
  readonly worktreeId: string
  readonly tabId: string
  readonly label: string
}

/** Return `unifiedTabs` with host-sourced `agent-session` labels mirrored, or `null` when unchanged. */
export function patchUnifiedTabsWithHostDrawnChatLabels(
  raw: unknown,
  labels: readonly DrawnChatLabelPatch[],
  mutateInPlace = false
): Record<string, unknown> | null {
  if (labels.length === 0 || !isWorkspaceSessionRecord(raw)) {
    return null
  }
  const byWorktree = new Map<string, Map<string, string>>()
  for (const { worktreeId, tabId, label } of labels) {
    let tabs = byWorktree.get(worktreeId)
    if (!tabs) {
      tabs = new Map<string, string>()
      byWorktree.set(worktreeId, tabs)
    }
    tabs.set(tabId, label)
  }
  let target: Record<string, unknown> | null = mutateInPlace ? raw : null
  let changed = false
  for (const [worktreeId, labelByTabId] of byWorktree) {
    const bucket = Object.hasOwn(raw, worktreeId) ? raw[worktreeId] : undefined
    if (!Array.isArray(bucket)) {
      continue
    }
    let nextBucket: unknown[] | null = null
    for (let i = 0; i < bucket.length; i += 1) {
      const tab: unknown = bucket[i]
      if (!tab || typeof tab !== 'object') {
        continue
      }
      const record = tab as { contentType?: unknown; id?: unknown; label?: unknown }
      if (record.contentType !== 'agent-session' || typeof record.id !== 'string') {
        continue
      }
      const nextLabel = labelByTabId.get(record.id)
      if (nextLabel !== undefined && record.label !== nextLabel) {
        nextBucket ??= [...bucket]
        nextBucket[i] = { ...record, label: nextLabel }
      }
    }
    if (nextBucket) {
      target ??= { ...raw }
      target[worktreeId] = nextBucket
      changed = true
    }
  }
  return changed ? target : null
}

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
