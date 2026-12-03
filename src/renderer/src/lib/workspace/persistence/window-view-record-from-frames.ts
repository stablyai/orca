// Build WindowViewRecord directly from held frames and saved slice entries, avoiding full Loader reloads.

import { layoutFrameWorkspace } from '../../../runtime/workspace-layout/frames/layout-frame-workspaces'
import type {
  PublishedPane,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { editorFileKey } from '../../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import {
  BROWSER_TAB_LAYOUT_FIELDS,
  BROWSER_TAB_WORKSPACE_FIELDS,
  EDITOR_DRAFT_FIELDS,
  type DesktopLayoutView,
  type LayoutContentFacts
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  childRecord,
  omitStoredFields,
  pickStoredFields
} from '../../../../../shared/workspace-layout/persistence/stored-record-fields'
import { workspaceKeys } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { duplicateEditorTabAliases } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-tabs'
import { nameBasedUuid } from '../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  readCanonicalPtyOwners,
  resolveCanonicalPtyClaim
} from '../../../../../shared/workspace-layout/terminal-topology/legacy-terminal-row-claims'
import { normalizeTerminalLayoutPtyOwnership } from '../../../../../shared/workspace-layout/terminal-topology/terminal-layout-pty-ownership'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type {
  TerminalPaneLayoutNode,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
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

/** Check whether a held frame's pane list already matches the layout tree's leaves in order. */
function frameLeavesMatchRoot(
  panes: readonly PublishedPane[],
  root: TerminalPaneLayoutNode | null
): boolean {
  let index = 0
  const walk = (node: TerminalPaneLayoutNode | null): boolean =>
    !node
      ? true
      : node.type === 'leaf'
        ? index < panes.length && panes[index++]!.leafId === node.leafId
        : walk(node.first) && walk(node.second)
  return walk(root) && index === panes.length
}

const frameTerminalTabPanes = (
  frame: PublishedWorkspaceLayout | undefined,
  rowId: string
): PublishedPane[] | null =>
  frame?.tabs.find((entry) => entry.kind === 'terminal' && entry.entityId === rowId)?.terminal
    ?.panes ?? null

/**
 * Build the window's view record for `workspaces` directly from the held frames and window copy.
 * Returns `null` when cross-workspace ties, duplicate leaves, legacy rows, or legacy tombstones
 * require the full Loader slow path (`windowViewRecordOf`).
 */
export function buildWindowViewRecordFromFrames(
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
    const unifiedEntries = ownEntry(window.unifiedTabs, key) ?? []
    const aliases =
      maps.has('groups') || needsTerminalOrTabs ? duplicateEditorTabAliases(unifiedEntries) : null

    if (maps.has('groups')) {
      const kept = (tabId: string): string => aliases?.get(tabId) ?? tabId
      for (const group of ownEntry(window.tabGroups, key) ?? []) {
        const recent =
          aliases && aliases.size > 0 && group.recentTabIds
            ? { recentTabIds: group.recentTabIds.map(kept) }
            : group.recentTabIds
              ? { recentTabIds: [...group.recentTabIds] }
              : group
        const activeTabId = group.activeTabId && kept(group.activeTabId)
        childRecord(groups, key)[group.id] ??= {
          activeTabId,
          ...pickStoredFields(recent, ['recentTabIds'])
        }
      }
    }

    if (maps.has('editorDrafts')) {
      for (const file of ownEntry(window.openFilesByWorktree, key) ?? []) {
        const draft = pickStoredFields(file, EDITOR_DRAFT_FIELDS)
        if (Object.keys(draft).length > 0) {
          childRecord(editorDrafts, key)[editorFileKey(file)] = draft
        }
      }
    }

    if (maps.has('browserTabs')) {
      for (const tab of ownEntry(window.browserTabsByWorktree, key) ?? []) {
        childRecord(browserTabs, key)[tab.id] = omitStoredFields(tab, [
          ...BROWSER_TAB_LAYOUT_FIELDS,
          ...BROWSER_TAB_WORKSPACE_FIELDS
        ])
      }
    }

    if (!needsTerminalOrTabs) {
      continue
    }
    if (index.duplicateRowWorkspaces.has(key)) {
      return null
    }
    const rows = ownEntry(window.tabsByWorktree, key) ?? []
    const rowByEntity = new Map<string, TerminalTab>()
    for (const row of rows) {
      if ((index.rowHomes.get(row.id)?.size ?? 0) !== 1) {
        return null
      }
      rowByEntity.set(row.id, row)
    }

    const merged = new Set<string>()
    const tabIds = new Set<string>()
    const browserEntities = new Set<string>()
    const keptTerminals: { row: TerminalTab; entry: Tab | undefined }[] = []

    for (const entry of unifiedEntries) {
      if (tabIds.has(entry.id) || aliases?.has(entry.id)) {
        continue
      }
      if (entry.contentType === 'terminal') {
        const row = rowByEntity.get(entry.entityId)
        if (!row || merged.has(row.id)) {
          continue
        }
        merged.add(row.id)
        tabIds.add(entry.id)
        keptTerminals.push({ row, entry })
      } else {
        tabIds.add(entry.id)
        if (entry.contentType === 'browser') {
          browserEntities.add(entry.entityId)
        }
        if (maps.has('tabLabels')) {
          childRecord(tabLabels, key)[entry.id] = entry.label
        }
      }
      if (maps.has('lastFocusedAt') && entry.lastFocusedAt !== undefined) {
        childRecord(lastFocusedAt, key)[entry.id] = entry.lastFocusedAt
      }
    }

    if (maps.has('tabLabels')) {
      for (const record of ownEntry(window.browserTabsByWorktree, key) ?? []) {
        if (!browserEntities.has(record.id)) {
          const id = nameBasedUuid(`browser-tab:${record.id}`)
          browserEntities.add(record.id)
          tabIds.add(id)
          childRecord(tabLabels, key)[id] = record.title
        }
      }
    }

    if (merged.size < rows.length) {
      const canonical = readCanonicalPtyOwners(window, key, rows)
      for (const row of rows) {
        if (
          !merged.has(row.id) &&
          resolveCanonicalPtyClaim(window, row, canonical).kind !== 'subsumed'
        ) {
          merged.add(row.id)
          keptTerminals.push({ row, entry: undefined })
        }
      }
    }

    const frame = maps.has('scrollback') ? layoutFrameWorkspace(key) : undefined
    for (const { row, entry } of keptTerminals) {
      if (maps.has('terminalRows')) {
        setOwn(terminalRows, row.id, {
          title: entry?.label ?? row.title,
          ...pickStoredFields(row, ['generation'])
        })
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
        const framePanes = frameTerminalTabPanes(frame, row.id)
        const leafIds =
          framePanes && frameLeavesMatchRoot(framePanes, normalized.root)
            ? framePanes.map((pane) => pane.leafId)
            : collectLayoutLeafIdsInOrder(normalized.root)
        for (const leafId of leafIds) {
          const buffer = ownEntry(normalized.buffersByLeafId, leafId)
          const scrollbackRef = ownEntry(normalized.scrollbackRefsByLeafId, leafId)
          if (buffer !== undefined || scrollbackRef !== undefined) {
            setOwn(scrollback, leafId, {
              ...(buffer !== undefined ? { buffer } : {}),
              ...(scrollbackRef !== undefined ? { scrollbackRef } : {})
            })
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
