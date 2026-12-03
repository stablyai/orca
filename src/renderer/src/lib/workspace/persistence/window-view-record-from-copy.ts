// Build WindowViewRecord directly from the window's saved partition copy using the Loader's shared per-workspace readers.

import { editorFileKey } from '../../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  DesktopLayoutView,
  LayoutContentFacts
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { childRecord } from '../../../../../shared/workspace-layout/persistence/stored-record-fields'
import { workspaceKeys } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { duplicateEditorTabAliases } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-tabs'
import { nameBasedUuid } from '../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  readStoredBrowserTabState,
  readStoredEditorDraft,
  readStoredGroupViews,
  readStoredPaneScrollback,
  readStoredTerminalRowFacts,
  resolveStoredWorkspaceTabs
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-stored-views'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { normalizeTerminalLayoutPtyOwnership } from '../../../../../shared/workspace-layout/terminal-topology/terminal-layout-pty-ownership'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { PartitionSaveIndex } from './partition-save-index'

type RecordMapName = Exclude<keyof WindowViewRecord, 'workspaces'>

const SEAM_EDITOR_DRAFT_FIELDS = ['openFilesByWorktree'] as const
const SEAM_PANE_FIELDS = ['terminalLayoutsByTabId'] as const
const SEAM_TERMINAL_ROW_FIELDS = ['tabsByWorktree', 'unifiedTabs'] as const
const SEAM_TAB_LABEL_FIELDS = ['unifiedTabs', 'browserTabsByWorktree'] as const
const SEAM_BROWSER_TAB_FIELDS = ['browserTabsByWorktree'] as const

const MAP_SOURCES: Record<RecordMapName, readonly string[]> = {
  groups: ['tabGroups'],
  lastFocusedAt: ['unifiedTabs'],
  editorDrafts: SEAM_EDITOR_DRAFT_FIELDS,
  panes: SEAM_PANE_FIELDS,
  scrollback: SEAM_PANE_FIELDS,
  terminalRows: SEAM_TERMINAL_ROW_FIELDS,
  tabLabels: SEAM_TAB_LABEL_FIELDS,
  browserTabs: SEAM_BROWSER_TAB_FIELDS
}

const RECORD_MAPS: readonly RecordMapName[] = [
  'groups',
  'lastFocusedAt',
  'editorDrafts',
  'panes',
  'scrollback',
  'terminalRows',
  'tabLabels',
  'browserTabs'
]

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

const hasLegacyTombstones = (session: WorkspaceSessionState): boolean =>
  Object.keys(session.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0

/**
 * Build the window's view record for `workspaces` directly from the window's saved partition copy.
 * Returns `null` when cross-workspace ties, duplicate leaves, legacy rows, or legacy tombstones
 * require the full Loader slow path (`windowViewRecordOf`).
 */
export function buildWindowViewRecordFromCopy(
  window: WorkspaceSessionState,
  workspaces: ReadonlySet<string> | null,
  changed: ReadonlySet<string> | null,
  index: PartitionSaveIndex
): WindowViewRecord | null {
  const maps = new Set(
    RECORD_MAPS.filter((map) => !changed || MAP_SOURCES[map].some((field) => changed.has(field)))
  )
  if (maps.size === 0 && workspaces) {
    return { workspaces: [...workspaces] }
  }
  const needsPanesOrScrollback = maps.has('panes') || maps.has('scrollback')
  const needsTerminalOrTabs =
    needsPanesOrScrollback ||
    maps.has('lastFocusedAt') ||
    maps.has('tabLabels') ||
    maps.has('terminalRows')

  const covered = workspaces
    ? [...workspaces]
    : [
        ...new Set([
          ...workspaceKeys(window),
          ...Object.keys(window.lastVisitedAtByWorktreeId ?? {})
        ])
      ]

  if (needsTerminalOrTabs) {
    if (hasLegacyTombstones(window)) {
      return null
    }
    index.ensureBuilt(window)
    if (needsPanesOrScrollback && (index.legacyRowCount > 0 || index.duplicateLeafCount > 0)) {
      return null
    }
    if (
      workspaces === null &&
      (index.sharedRowCount > 0 || index.duplicateRowWorkspaces.size > 0)
    ) {
      return null
    }
  }

  const groups: DesktopLayoutView['groups'] = {}
  const lastFocusedAt: DesktopLayoutView['lastFocusedAt'] = {}
  const editorDrafts: DesktopLayoutView['editorDrafts'] = {}
  const panes: DesktopLayoutView['panes'] = {}
  const scrollback: LayoutContentFacts['scrollback'] = {}
  const terminalRows: LayoutContentFacts['terminalRows'] = {}
  const tabLabels: LayoutContentFacts['tabLabels'] = {}
  const browserTabs: LayoutContentFacts['browserTabs'] = {}

  for (const key of covered) {
    if (maps.has('editorDrafts')) {
      for (const file of ownEntry(window.openFilesByWorktree, key) ?? []) {
        const draft = readStoredEditorDraft(file)
        if (draft) {
          childRecord(editorDrafts, key)[editorFileKey(file)] = draft
        }
      }
    }

    if (maps.has('browserTabs')) {
      for (const tab of ownEntry(window.browserTabsByWorktree, key) ?? []) {
        childRecord(browserTabs, key)[tab.id] = readStoredBrowserTabState(tab)
      }
    }

    if (!needsTerminalOrTabs) {
      if (maps.has('groups')) {
        const storedGroups = ownEntry(window.tabGroups, key) ?? []
        if (storedGroups.length > 0) {
          const aliases = duplicateEditorTabAliases(ownEntry(window.unifiedTabs, key) ?? [])
          readStoredGroupViews(storedGroups, aliases, childRecord(groups, key))
        }
      }
      continue
    }

    if (index.duplicateRowWorkspaces.has(key)) {
      return null
    }
    const rows = ownEntry(window.tabsByWorktree, key) ?? []
    for (const row of rows) {
      if ((index.rowHomes.get(row.id)?.size ?? 0) !== 1) {
        return null
      }
    }

    const resolved = resolveStoredWorkspaceTabs(window, key, rows, { mintId: nameBasedUuid })
    if (maps.has('groups')) {
      const storedGroups = ownEntry(window.tabGroups, key) ?? []
      if (storedGroups.length > 0) {
        readStoredGroupViews(storedGroups, resolved.aliases, childRecord(groups, key))
      }
    }

    const keptTerminals: { row: TerminalTab; entry: Tab | undefined }[] = []
    for (const item of resolved.unified) {
      if (item.kind === 'terminal') {
        keptTerminals.push({ row: item.row, entry: item.entry })
      } else if (maps.has('tabLabels')) {
        childRecord(tabLabels, key)[item.entry.id] = item.entry.label
      }
      if (maps.has('lastFocusedAt') && item.entry.lastFocusedAt !== undefined) {
        childRecord(lastFocusedAt, key)[item.entry.id] = item.entry.lastFocusedAt
      }
    }
    if (maps.has('tabLabels')) {
      for (const { id, record } of resolved.orphanBrowsers) {
        childRecord(tabLabels, key)[id] = record.title
      }
    }
    for (const row of resolved.unmergedTerminals) {
      keptTerminals.push({ row, entry: undefined })
    }

    for (const { row, entry } of keptTerminals) {
      if (maps.has('terminalRows')) {
        setOwn(terminalRows, row.id, readStoredTerminalRowFacts(row, entry))
      }
      if (!needsPanesOrScrollback) {
        continue
      }
      const stored = ownEntry(window.terminalLayoutsByTabId, row.id)
      if (!stored) {
        return null
      }
      const normalized = normalizeTerminalLayoutPtyOwnership(stored).snapshot
      if (maps.has('panes')) {
        setOwn(panes, row.id, {
          activeLeafId: normalized.activeLeafId,
          expandedLeafId: normalized.expandedLeafId
        })
      }
      if (maps.has('scrollback')) {
        for (const leafId of collectLayoutLeafIdsInOrder(normalized.root)) {
          const entryScrollback = readStoredPaneScrollback(normalized, leafId)
          if (entryScrollback) {
            setOwn(scrollback, leafId, entryScrollback)
          }
        }
      }
    }
  }

  return {
    workspaces: covered,
    ...(maps.has('groups') ? { groups } : {}),
    ...(maps.has('lastFocusedAt') ? { lastFocusedAt } : {}),
    ...(maps.has('editorDrafts') ? { editorDrafts } : {}),
    ...(maps.has('panes') ? { panes } : {}),
    ...(maps.has('scrollback') ? { scrollback } : {}),
    ...(maps.has('terminalRows') ? { terminalRows } : {}),
    ...(maps.has('tabLabels') ? { tabLabels } : {}),
    ...(maps.has('browserTabs') ? { browserTabs } : {})
  }
}
