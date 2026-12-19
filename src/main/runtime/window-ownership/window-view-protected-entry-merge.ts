import type { TerminalLayoutSnapshot } from '../../../shared/workspace-layout/terminal-tab-types'
import type { TabGroup } from '../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  PersistedBrowserPage,
  PersistedOpenFile
} from '../../../shared/workspace-session/workspace-session-state-types'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Merge local-only scrollback leaves so an unhydrated window cannot erase omitted leaves on the same tab. */
export function mergeProtectedLocalOnlyScrollback(
  stored: Readonly<Record<string, string>>,
  incoming: Readonly<Record<string, string>>
): Record<string, string> {
  let merged: Record<string, string> | null = null
  for (const [leafId, buffer] of Object.entries(stored)) {
    if (!Object.hasOwn(incoming, leafId)) {
      merged ??= { ...incoming }
      Object.defineProperty(merged, leafId, {
        value: buffer,
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  return merged ?? { ...incoming }
}

/** Merge a terminal layout snapshot so an unhydrated window cannot drop stored scrollback leaves or pane focus. */
export function mergeProtectedTerminalLayout(
  stored: TerminalLayoutSnapshot,
  incoming: TerminalLayoutSnapshot
): TerminalLayoutSnapshot {
  let buffers = incoming.buffersByLeafId
  for (const [leafId, buffer] of Object.entries(stored.buffersByLeafId ?? {})) {
    if (
      !Object.hasOwn(buffers ?? {}, leafId) &&
      !Object.hasOwn(incoming.scrollbackRefsByLeafId ?? {}, leafId)
    ) {
      buffers = { ...buffers, [leafId]: buffer }
    }
  }
  let refs = incoming.scrollbackRefsByLeafId
  for (const [leafId, ref] of Object.entries(stored.scrollbackRefsByLeafId ?? {})) {
    if (!Object.hasOwn(refs ?? {}, leafId) && !Object.hasOwn(buffers ?? {}, leafId)) {
      refs = { ...refs, [leafId]: ref }
    }
  }
  const activeLeafId = incoming.activeLeafId ?? stored.activeLeafId
  const expandedLeafId = incoming.expandedLeafId ?? stored.expandedLeafId
  if (
    buffers === incoming.buffersByLeafId &&
    refs === incoming.scrollbackRefsByLeafId &&
    activeLeafId === incoming.activeLeafId &&
    expandedLeafId === incoming.expandedLeafId
  ) {
    return incoming
  }
  return {
    ...incoming,
    activeLeafId,
    expandedLeafId,
    ...(buffers !== undefined ? { buffersByLeafId: buffers } : {}),
    ...(refs !== undefined ? { scrollbackRefsByLeafId: refs } : {})
  }
}

/** Preserve stored items omitted by an unhydrated window for id-keyed arrays (browser pages, tabs, groups). */
export function mergeProtectedByIdArray<T extends { readonly id: string }>(
  stored: readonly T[],
  incoming: readonly T[]
): T[] {
  if (stored.length === 0) {
    return [...incoming]
  }
  const incomingIds = new Set(incoming.map((item) => item.id))
  const preserved = stored.filter((item) => !incomingIds.has(item.id))
  return preserved.length === 0 ? [...incoming] : [...incoming, ...preserved]
}

export function mergeProtectedBrowserPages(
  stored: readonly PersistedBrowserPage[],
  incoming: readonly PersistedBrowserPage[]
): PersistedBrowserPage[] {
  return mergeProtectedByIdArray(stored, incoming)
}

export function mergeProtectedTabGroups(
  stored: readonly TabGroup[],
  incoming: readonly TabGroup[]
): TabGroup[] {
  const storedById = new Map(stored.map((group) => [group.id, group]))
  const mergedIncoming = incoming.map((group) => {
    const prev = storedById.get(group.id)
    if (!prev) {
      return group
    }
    const recentTabIds =
      group.recentTabIds && group.recentTabIds.length > 0 ? group.recentTabIds : prev.recentTabIds
    const activeTabId = group.activeTabId ?? prev.activeTabId
    if (recentTabIds === group.recentTabIds && activeTabId === group.activeTabId) {
      return group
    }
    return {
      ...group,
      activeTabId,
      ...(recentTabIds ? { recentTabIds } : {})
    }
  })
  return mergeProtectedByIdArray(stored, mergedIncoming)
}

export function mergeProtectedOpenFiles(
  stored: readonly PersistedOpenFile[],
  incoming: readonly PersistedOpenFile[]
): PersistedOpenFile[] {
  const storedByPath = new Map(stored.map((file) => [file.filePath, file]))
  const incomingPaths = new Set<string>()
  const merged = incoming.map((file) => {
    incomingPaths.add(file.filePath)
    const prev = storedByPath.get(file.filePath)
    if (prev && file.dirtyDraftContent === undefined && prev.dirtyDraftContent !== undefined) {
      return { ...file, dirtyDraftContent: prev.dirtyDraftContent }
    }
    return file
  })
  for (const file of stored) {
    if (!incomingPaths.has(file.filePath)) {
      merged.push(file)
    }
  }
  return merged
}

/** Merge a single `session:patch-entries` `set` value for a protected (unhydrated) key without erasing omitted sub-entries. */
export function mergeProtectedEntriesSetValue(
  field: string,
  storedValue: unknown,
  incomingValue: unknown
): unknown {
  if (storedValue === undefined) {
    return incomingValue
  }
  if (
    field === 'localOnlyScrollbackByTabId' &&
    isPlainRecord(storedValue) &&
    isPlainRecord(incomingValue)
  ) {
    const merged: Record<string, unknown> = { ...incomingValue }
    for (const [leafId, buffer] of Object.entries(storedValue)) {
      if (!Object.hasOwn(merged, leafId)) {
        Object.defineProperty(merged, leafId, {
          value: buffer,
          enumerable: true,
          configurable: true,
          writable: true
        })
      }
    }
    return merged
  }
  if (
    field === 'terminalLayoutsByTabId' &&
    isPlainRecord(storedValue) &&
    isPlainRecord(incomingValue) &&
    'root' in storedValue &&
    'root' in incomingValue
  ) {
    return mergeProtectedTerminalLayout(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminalLayoutsByTabId entries are TerminalLayoutSnapshot records; root presence checked above.
      storedValue as unknown as TerminalLayoutSnapshot,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminalLayoutsByTabId entries are TerminalLayoutSnapshot records; root presence checked above.
      incomingValue as unknown as TerminalLayoutSnapshot
    )
  }
  if (Array.isArray(storedValue) && Array.isArray(incomingValue)) {
    if (field === 'openFilesByWorktree') {
      return mergeProtectedOpenFiles(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: openFilesByWorktree entries are PersistedOpenFile arrays.
        storedValue as PersistedOpenFile[],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: openFilesByWorktree entries are PersistedOpenFile arrays.
        incomingValue as PersistedOpenFile[]
      )
    }
    if (field === 'tabGroups') {
      return mergeProtectedTabGroups(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tabGroups entries are TabGroup arrays.
        storedValue as TabGroup[],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tabGroups entries are TabGroup arrays.
        incomingValue as TabGroup[]
      )
    }
    if (
      field === 'browserPagesByWorkspace' ||
      field === 'tabsByWorktree' ||
      field === 'browserTabsByWorktree' ||
      field === 'unifiedTabs'
    ) {
      return mergeProtectedByIdArray(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these fields hold id-keyed row arrays.
        storedValue as { readonly id: string }[],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these fields hold id-keyed row arrays.
        incomingValue as { readonly id: string }[]
      )
    }
  }
  return incomingValue
}
