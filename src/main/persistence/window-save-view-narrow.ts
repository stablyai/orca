// Narrows a whole-partition WindowViewRecord (e.g. shutdown checkpoint / session:set) down to only
// the workspaces whose view or content facts actually differ from main's stored session, so
// windowViewSaveForMain hits the sliced path (or skips loading entirely) instead of running a full
// 3,925-worktree loadWorkspaceLayoutParts per open window on quit.

import { structuralValuesEqual } from '../../shared/collections/structural-value-equality'
import { editorFileKey } from '../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  DesktopLayoutView,
  LayoutContentFacts
} from '../../shared/workspace-layout/persistence/workspace-layout-beside'
import { duplicateEditorTabAliases } from '../../shared/workspace-layout/persistence/workspace-layout-load-tabs'
import { cachedSessionRefsForSession } from '../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { nameBasedUuid } from '../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  readStoredBrowserTabState,
  readStoredEditorDraft,
  readStoredGroupViews,
  readStoredPaneScrollback,
  readStoredTerminalRowFacts,
  resolveStoredWorkspaceTabs
} from '../../shared/workspace-layout/persistence/workspace-layout-stored-views'
import type { WindowViewRecord } from '../../shared/workspace-layout/persistence/window-view-record'
import type { Tab } from '../../shared/workspace-layout/tab-groups/tab-types'
import { normalizeTerminalLayoutPtyOwnership } from '../../shared/workspace-layout/terminal-topology/terminal-layout-pty-ownership'
import { collectLayoutLeafIdsInOrder } from '../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { TerminalTab } from '../../shared/workspace-layout/terminal-tab-types'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'

const ownEntry = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined

const setOwn = <T>(record: Record<string, T>, key: string, value: T): void => {
  if (key === '__proto__') {
    Object.defineProperty(record, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true
    })
  } else {
    record[key] = value
  }
}

const isEmptyRecord = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && Object.keys(v).length === 0

function sameOptionalRecord(sent: unknown, stored: unknown): boolean {
  if (sent === undefined) {
    return stored === undefined || isEmptyRecord(stored)
  }
  if (stored === undefined) {
    return isEmptyRecord(sent)
  }
  return structuralValuesEqual(sent, stored)
}

function hasNewVisitedOwner(
  stored: WorkspaceSessionState,
  visited: Readonly<Record<string, number>> | undefined,
  key: string
): boolean {
  return Boolean(
    visited && Object.hasOwn(visited, key) && !Object.hasOwn(stored.tabsByWorktree ?? {}, key)
  )
}

function workspaceViewDiffers(
  stored: WorkspaceSessionState,
  own: WorkspaceSessionPatch,
  record: WindowViewRecord,
  key: string
): boolean {
  if (hasNewVisitedOwner(stored, own.lastVisitedAtByWorktreeId, key)) {
    return true
  }
  if (record.editorDrafts) {
    const storedDrafts: DesktopLayoutView['editorDrafts'][string] = {}
    for (const file of ownEntry(stored.openFilesByWorktree, key) ?? []) {
      const draft = readStoredEditorDraft(file)
      if (draft) {
        storedDrafts[editorFileKey(file)] = draft
      }
    }
    if (!sameOptionalRecord(ownEntry(record.editorDrafts, key), storedDrafts)) {
      return true
    }
  }
  if (record.browserTabs) {
    const storedBrowsers: LayoutContentFacts['browserTabs'][string] = {}
    for (const tab of ownEntry(stored.browserTabsByWorktree, key) ?? []) {
      storedBrowsers[tab.id] = readStoredBrowserTabState(tab)
    }
    if (!sameOptionalRecord(ownEntry(record.browserTabs, key), storedBrowsers)) {
      return true
    }
  }
  const needsPanesOrScrollback = Boolean(record.panes || record.scrollback)
  const needsTerminalOrTabs =
    needsPanesOrScrollback ||
    Boolean(record.lastFocusedAt || record.tabLabels || record.terminalRows)
  const groupsDiffer = (aliases: ReadonlyMap<string, string>): boolean => {
    if (!record.groups) {
      return false
    }
    const storedGroups = ownEntry(stored.tabGroups, key) ?? []
    const groupsView: DesktopLayoutView['groups'][string] = {}
    if (storedGroups.length > 0) {
      readStoredGroupViews(storedGroups, aliases, groupsView)
    }
    return !sameOptionalRecord(ownEntry(record.groups, key), groupsView)
  }
  if (!needsTerminalOrTabs) {
    return groupsDiffer(duplicateEditorTabAliases(ownEntry(stored.unifiedTabs, key) ?? []))
  }

  const rows = ownEntry(stored.tabsByWorktree, key) ?? []
  const seenRowIds = new Set<string>()
  for (const row of rows) {
    if (seenRowIds.has(row.id)) {
      return true
    }
    seenRowIds.add(row.id)
  }
  const resolved = resolveStoredWorkspaceTabs(stored, key, rows, { mintId: nameBasedUuid })
  if (groupsDiffer(resolved.aliases)) {
    return true
  }

  const storedLastFocused: DesktopLayoutView['lastFocusedAt'][string] = {}
  const storedTabLabels: LayoutContentFacts['tabLabels'][string] = {}
  const keptTerminals: { row: TerminalTab; entry: Tab | undefined }[] = []
  for (const item of resolved.unified) {
    if (item.kind === 'terminal') {
      keptTerminals.push({ row: item.row, entry: item.entry })
    } else if (record.tabLabels) {
      storedTabLabels[item.entry.id] = item.entry.label
    }
    if (record.lastFocusedAt && item.entry.lastFocusedAt !== undefined) {
      storedLastFocused[item.entry.id] = item.entry.lastFocusedAt
    }
  }
  if (record.tabLabels) {
    for (const { id, record: browser } of resolved.orphanBrowsers) {
      storedTabLabels[id] = browser.title
    }
    if (!sameOptionalRecord(ownEntry(record.tabLabels, key), storedTabLabels)) {
      return true
    }
  }
  if (
    record.lastFocusedAt &&
    !sameOptionalRecord(ownEntry(record.lastFocusedAt, key), storedLastFocused)
  ) {
    return true
  }
  for (const row of resolved.unmergedTerminals) {
    keptTerminals.push({ row, entry: undefined })
  }

  for (const { row, entry } of keptTerminals) {
    if (record.terminalRows) {
      const sentFact = ownEntry(record.terminalRows, row.id)
      if (!sentFact || !structuralValuesEqual(sentFact, readStoredTerminalRowFacts(row, entry))) {
        return true
      }
    }
    if (!needsPanesOrScrollback) {
      continue
    }
    const storedLayout = ownEntry(stored.terminalLayoutsByTabId, row.id)
    if (!storedLayout) {
      return true
    }
    const normalized = normalizeTerminalLayoutPtyOwnership(storedLayout).snapshot
    if (record.panes) {
      const sentPane = ownEntry(record.panes, row.id)
      if (
        !sentPane ||
        sentPane.activeLeafId !== normalized.activeLeafId ||
        sentPane.expandedLeafId !== normalized.expandedLeafId
      ) {
        return true
      }
    }
    if (record.scrollback) {
      for (const leafId of collectLayoutLeafIdsInOrder(normalized.root)) {
        const storedScrollback = readStoredPaneScrollback(normalized, leafId)
        const sentScrollback = ownEntry(record.scrollback, leafId)
        if (storedScrollback === null) {
          if (sentScrollback !== undefined) {
            return true
          }
        } else if (!sentScrollback || !structuralValuesEqual(sentScrollback, storedScrollback)) {
          return true
        }
      }
    }
  }
  return false
}

function pickRecordKeys<T>(
  source: Record<string, T> | undefined,
  keys: Iterable<string>
): Record<string, T> | undefined {
  if (!source) {
    return undefined
  }
  const out: Record<string, T> = {}
  for (const key of keys) {
    if (Object.hasOwn(source, key)) {
      setOwn(out, key, source[key]!)
    }
  }
  return out
}

export function narrowWindowViewRecordForStored(
  stored: WorkspaceSessionState,
  own: WorkspaceSessionPatch,
  record: WindowViewRecord
): WindowViewRecord {
  if (record.workspaces.length <= 64) {
    return record
  }
  const cached = cachedSessionRefsForSession(stored)
  if (!cached) {
    return record
  }
  const refs = cached.refs
  const changedWorkspaces: string[] = []
  for (const key of record.workspaces) {
    const heldRefs = refs.get(key)
    if (!heldRefs) {
      if (
        hasNewVisitedOwner(stored, own.lastVisitedAtByWorktreeId, key) ||
        ownEntry(record.groups, key) !== undefined ||
        ownEntry(record.lastFocusedAt, key) !== undefined ||
        ownEntry(record.editorDrafts, key) !== undefined ||
        ownEntry(record.tabLabels, key) !== undefined ||
        ownEntry(record.browserTabs, key) !== undefined
      ) {
        changedWorkspaces.push(key)
      }
      continue
    }
    let hasSharedRef = false
    for (const ref of heldRefs) {
      if (refs.keysFor(ref).size > 1) {
        hasSharedRef = true
        break
      }
    }
    if (hasSharedRef || workspaceViewDiffers(stored, own, record, key)) {
      changedWorkspaces.push(key)
    }
  }
  if (changedWorkspaces.length === record.workspaces.length) {
    return record
  }
  if (changedWorkspaces.length === 0) {
    return { workspaces: [] }
  }
  const tabIds = new Set<string>()
  const leafIds = new Set<string>()
  for (const key of changedWorkspaces) {
    for (const row of ownEntry(stored.tabsByWorktree, key) ?? []) {
      tabIds.add(row.id)
      const layout = ownEntry(stored.terminalLayoutsByTabId, row.id)
      if (layout) {
        for (const leafId of collectLayoutLeafIdsInOrder(layout.root)) {
          leafIds.add(leafId)
        }
      }
    }
  }
  return {
    workspaces: changedWorkspaces,
    ...(record.groups ? { groups: pickRecordKeys(record.groups, changedWorkspaces) } : {}),
    ...(record.lastFocusedAt
      ? { lastFocusedAt: pickRecordKeys(record.lastFocusedAt, changedWorkspaces) }
      : {}),
    ...(record.editorDrafts
      ? { editorDrafts: pickRecordKeys(record.editorDrafts, changedWorkspaces) }
      : {}),
    ...(record.tabLabels ? { tabLabels: pickRecordKeys(record.tabLabels, changedWorkspaces) } : {}),
    ...(record.browserTabs
      ? { browserTabs: pickRecordKeys(record.browserTabs, changedWorkspaces) }
      : {}),
    ...(record.panes ? { panes: pickRecordKeys(record.panes, tabIds) } : {}),
    ...(record.terminalRows ? { terminalRows: pickRecordKeys(record.terminalRows, tabIds) } : {}),
    ...(record.scrollback ? { scrollback: pickRecordKeys(record.scrollback, leafIds) } : {})
  }
}

export function hasAnyNewVisitedOwner(
  stored: WorkspaceSessionState,
  visited: Readonly<Record<string, number>> | undefined
): boolean {
  if (!visited) {
    return false
  }
  for (const key of Object.keys(visited)) {
    if (hasNewVisitedOwner(stored, visited, key)) {
      return true
    }
  }
  return false
}
