import { structuralValuesEqual } from '../../shared/collections/structural-value-equality'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import type { TouchedSessionRecords } from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import type { WindowViewRecord } from '../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionEntriesPatch } from '../../shared/workspace-session/workspace-session-entries-patch'
import { isWorkspaceSessionRecord } from '../../shared/workspace-session/workspace-session-host-records'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import type { Store } from './loading-store/store'
import {
  windowViewPatchForMain,
  windowViewSaveForMain,
  type ReconnectFactsFor
} from './window-save-view'
import { windowWrittenWorkspaces } from './window-session-written-workspaces'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../runtime/terminal/surface/layout-cache-oracle-gate'

export function createMainWindowViewTranslators(
  store: Store,
  reconnectFactsFor: ReconnectFactsFor | undefined
) {
  return {
    sessionForMain: (
      args: WorkspaceSessionState,
      hostId: string | null | undefined,
      view: WindowViewRecord | undefined
    ) =>
      windowViewSaveForMain(
        store.getWorkspaceSession(hostId),
        args,
        hostId,
        view,
        reconnectFactsFor,
        store
      ),
    patchForMain: (
      args: WorkspaceSessionPatch,
      hostId: string | null | undefined,
      entries: WorkspaceSessionEntriesPatch | undefined,
      view: WindowViewRecord | undefined
    ) => {
      const stored = store.getWorkspaceSession(hostId)
      const { patch, touched, unkept } = windowViewPatchForMain(
        stored,
        args,
        hostId,
        view,
        reconnectFactsFor,
        store,
        entries
      )
      return {
        save: patch,
        touched,
        written: touched ? windowWrittenWorkspaces(stored, patch, touched, entries) : undefined,
        unkept
      }
    }
  }
}

/** Build per-field changed-key sets for entries patches cloned directly from `stored`, enabling O(touched keys) noop checks. */
export function buildChangedKeysByField(
  entries: WorkspaceSessionEntriesPatch | undefined,
  save: WorkspaceSessionPatch,
  touched: TouchedSessionRecords | null | undefined
): Map<string, Set<string>> | undefined {
  if (!entries) {
    return undefined
  }
  const wholeFields = entries.fields ?? {}
  const entryChanges = entries.entries ?? {}
  const changed = new Map<string, Set<string>>()
  for (const [field, changes] of Object.entries(entryChanges)) {
    if (
      !changes ||
      Object.hasOwn(wholeFields, field) ||
      !Object.hasOwn(save, field) ||
      field === 'remoteSessionIdsByTabId' ||
      (!ORCA_LAYOUT_OWNER_IS_MAIN && field === 'sleepingAgentSessionsByPaneKey')
    ) {
      continue
    }
    const keys = new Set<string>(Object.keys(changes.set ?? {}))
    for (const key of changes.remove ?? []) {
      keys.add(key)
    }
    changed.set(field, keys)
  }
  if (touched) {
    for (const [field, keys] of touched) {
      if (keys === null || Object.hasOwn(wholeFields, field)) {
        changed.delete(field)
        continue
      }
      const existing = changed.get(field)
      if (existing) {
        for (const key of keys) {
          existing.add(key)
        }
      } else {
        changed.set(field, new Set(keys))
      }
    }
  }
  return changed
}

/** Comparing with the stored partition, not a past write, also sees other writers and timed rules.
 *  When `changedKeysByField` names the exact keys mutated in a record cloned from `stored`, only those keys are compared. */
export function isNoopWindowSessionPatch(
  stored: WorkspaceSessionState,
  patch: WorkspaceSessionPatch,
  changedKeysByField?: ReadonlyMap<string, ReadonlySet<string>>
): boolean {
  return Object.entries(patch).every(([field, value]) => {
    const storedField = Object.getOwnPropertyDescriptor(stored, field)
    if (storedField === undefined) {
      return false
    }
    const keys = changedKeysByField?.get(field)
    if (keys && isWorkspaceSessionRecord(storedField.value) && isWorkspaceSessionRecord(value)) {
      const prev = storedField.value
      for (const key of keys) {
        const hadPrev = Object.hasOwn(prev, key)
        const hasNext = Object.hasOwn(value, key)
        if (hadPrev !== hasNext) {
          return false
        }
        if (hadPrev && !structuralValuesEqual(prev[key], value[key])) {
          return false
        }
      }
      return true
    }
    return structuralValuesEqual(storedField.value, value)
  })
}

/** Scoped no-op check; the test-mode oracle asserts it agrees with the full comparison. */
export function isNoopWindowSessionPatchScoped(
  stored: WorkspaceSessionState,
  patch: WorkspaceSessionPatch,
  changedKeysByField: ReadonlyMap<string, ReadonlySet<string>> | undefined,
  hostId: string | null | undefined
): boolean {
  const scoped = isNoopWindowSessionPatch(stored, patch, changedKeysByField)
  if (changedKeysByField && isMainLayoutCacheOracleEnabled()) {
    const full = isNoopWindowSessionPatch(stored, patch)
    if (full !== scoped) {
      failMainLayoutCacheOracle('window-session-patch-noop', String(hostId ?? 'local'), [
        `scoped=${scoped} full=${full} fields=${Object.keys(patch).join(',')}`
      ])
    }
  }
  return scoped
}
