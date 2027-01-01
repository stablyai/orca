// Build WindowViewRecord directly from the window's saved partition copy using the Loader's shared per-workspace readers.

import { editorFileKey } from '#shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { childRecord } from '#shared/workspace-layout/persistence/stored-record-fields'
import { workspaceKeys } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { duplicateEditorTabAliases } from '#shared/workspace-layout/persistence/workspace-layout-load-tabs'
import { nameBasedUuid } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  readStoredBrowserTabState,
  readStoredEditorDraft,
  readStoredGroupViews,
  readStoredPaneScrollback,
  readStoredTerminalRowFacts,
  resolveStoredWorkspaceTabs
} from '#shared/workspace-layout/persistence/workspace-layout-stored-views'
import type { WindowViewRecord } from '#shared/workspace-layout/persistence/window-view-record'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { normalizeTerminalLayoutPtyOwnership } from '#shared/workspace-layout/terminal-topology/terminal-layout-pty-ownership'
import { collectLayoutLeafIdsInOrder } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '#shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { PartitionSaveIndex } from './partition-save-index'

type RecordMapName = Exclude<keyof WindowViewRecord, 'workspaces'>
type ResolvedTabs = ReturnType<typeof resolveStoredWorkspaceTabs>
type KeptTerminal = { row: TerminalTab; entry: Tab | undefined }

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

type ViewMaps = Required<Omit<WindowViewRecord, 'workspaces'>>

function readEditorDrafts(window: WorkspaceSessionState, key: string, maps: ViewMaps): void {
  for (const file of ownEntry(window.openFilesByWorktree, key) ?? []) {
    const draft = readStoredEditorDraft(file)
    if (draft) {
      childRecord(maps.editorDrafts, key)[editorFileKey(file)] = draft
    }
  }
}

function readBrowserTabs(window: WorkspaceSessionState, key: string, maps: ViewMaps): void {
  for (const tab of ownEntry(window.browserTabsByWorktree, key) ?? []) {
    childRecord(maps.browserTabs, key)[tab.id] = readStoredBrowserTabState(tab)
  }
}

function readGroups(
  window: WorkspaceSessionState,
  key: string,
  maps: ViewMaps,
  aliases?: ResolvedTabs['aliases']
): void {
  const storedGroups = ownEntry(window.tabGroups, key) ?? []
  if (storedGroups.length > 0) {
    readStoredGroupViews(
      storedGroups,
      aliases ?? duplicateEditorTabAliases(ownEntry(window.unifiedTabs, key) ?? []),
      childRecord(maps.groups, key)
    )
  }
}

/** Labels and focus times of every tab; returns the terminals, whose own facts are read next. */
function readTabs(
  resolved: ResolvedTabs,
  key: string,
  maps: ViewMaps,
  wanted: ReadonlySet<RecordMapName>
): KeptTerminal[] {
  const terminals: KeptTerminal[] = []
  for (const item of resolved.unified) {
    if (item.kind === 'terminal') {
      terminals.push({ row: item.row, entry: item.entry })
    } else if (wanted.has('tabLabels')) {
      childRecord(maps.tabLabels, key)[item.entry.id] = item.entry.label
    }
    if (wanted.has('lastFocusedAt') && item.entry.lastFocusedAt !== undefined) {
      childRecord(maps.lastFocusedAt, key)[item.entry.id] = item.entry.lastFocusedAt
    }
  }
  if (wanted.has('tabLabels')) {
    for (const { id, record } of resolved.orphanBrowsers) {
      childRecord(maps.tabLabels, key)[id] = record.title
    }
  }
  for (const row of resolved.unmergedTerminals) {
    terminals.push({ row, entry: undefined })
  }
  return terminals
}

function readPanes(
  stored: TerminalLayoutSnapshot,
  row: TerminalTab,
  maps: ViewMaps,
  wanted: ReadonlySet<RecordMapName>
): void {
  const normalized = normalizeTerminalLayoutPtyOwnership(stored).snapshot
  if (wanted.has('panes')) {
    setOwn(maps.panes, row.id, {
      activeLeafId: normalized.activeLeafId,
      expandedLeafId: normalized.expandedLeafId
    })
  }
  if (wanted.has('scrollback')) {
    for (const leafId of collectLayoutLeafIdsInOrder(normalized.root)) {
      const entryScrollback = readStoredPaneScrollback(normalized, leafId)
      if (entryScrollback) {
        setOwn(maps.scrollback, leafId, entryScrollback)
      }
    }
  }
}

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
  const wanted = new Set(
    RECORD_MAPS.filter((map) => !changed || MAP_SOURCES[map].some((field) => changed.has(field)))
  )
  if (wanted.size === 0 && workspaces) {
    return { workspaces: [...workspaces] }
  }
  const needsPanesOrScrollback = wanted.has('panes') || wanted.has('scrollback')
  const needsTerminalOrTabs =
    needsPanesOrScrollback ||
    wanted.has('lastFocusedAt') ||
    wanted.has('tabLabels') ||
    wanted.has('terminalRows')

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

  const maps: ViewMaps = {
    groups: {},
    lastFocusedAt: {},
    editorDrafts: {},
    panes: {},
    scrollback: {},
    terminalRows: {},
    tabLabels: {},
    browserTabs: {}
  }
  for (const key of covered) {
    if (wanted.has('editorDrafts')) {
      readEditorDrafts(window, key, maps)
    }
    if (wanted.has('browserTabs')) {
      readBrowserTabs(window, key, maps)
    }
    if (!needsTerminalOrTabs) {
      if (wanted.has('groups')) {
        readGroups(window, key, maps)
      }
      continue
    }

    if (index.duplicateRowWorkspaces.has(key)) {
      return null
    }
    const rows = ownEntry(window.tabsByWorktree, key) ?? []
    if (rows.some((row) => index.rowHomes.get(row.id)?.size !== 1)) {
      return null
    }
    const resolved = resolveStoredWorkspaceTabs(window, key, rows, { mintId: nameBasedUuid })
    if (wanted.has('groups')) {
      readGroups(window, key, maps, resolved.aliases)
    }
    for (const { row, entry } of readTabs(resolved, key, maps, wanted)) {
      if (wanted.has('terminalRows')) {
        setOwn(maps.terminalRows, row.id, readStoredTerminalRowFacts(row, entry))
      }
      if (needsPanesOrScrollback) {
        const stored = ownEntry(window.terminalLayoutsByTabId, row.id)
        if (!stored) {
          return null
        }
        readPanes(stored, row, maps, wanted)
      }
    }
  }

  const record: WindowViewRecord = { workspaces: covered }
  for (const name of wanted) {
    Object.assign(record, { [name]: maps[name] })
  }
  return record
}
