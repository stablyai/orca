// Apply pane-tree and binding-only changes directly to known terminal tabs, resolving focus and normalization like full builds; fall back when direct patching cannot reproduce a build.
// Every tab is compared, not only those the frame changed: a pane's own binding write can run ahead of the frames, and a build replaces it.

import {
  isPendingPaneStartStatus,
  resolvePtyBoundActiveLeafId
} from '@/lib/terminal/layout/terminal-layout-active-leaf'
import type { AppState } from '@/store/types'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import { shownLiveTitle } from '@/store/workspace-layout/frames/frame-slice-live-titles'
import { frameTabTitleChange, type FrameTitleChanges } from './frame-title-changes'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { sameJson } from '#shared/workspace-layout/persistence/workspace-layout-load-report'
import { isTerminalLeafId } from '#shared/workspace-layout/stable-pane-id'
import { TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT } from '#shared/terminal/replay/terminal-scrollback-limits'
import { isUtf8ByteLengthWithinLimit } from '#shared/text/utf8-byte-limits'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '#shared/workspace-layout/terminal-tab-types'
import { collectLayoutLeafIdsInOrder } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { saveTerminalLayout } from '#shared/workspace-layout/persistence/workspace-layout-save-tabs'
import { pickStoredFields } from '#shared/workspace-layout/persistence/stored-record-fields'
import type { PaneScrollback } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import type { LayoutLeaf } from '#shared/workspace-layout/workspace-layout-model'
import { drawnTerminalTabLayout } from '@/store/terminals/hydration/workspace-terminal-layout-plan'
import type { TerminalTabTitleUpdate } from '@/store/terminals/tabs/presentation/terminal-tab-title-batch'
import type {
  PublishedPane,
  PublishedTab,
  PublishedWorkspaceLayout
} from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'

type TerminalLayouts = AppState['terminalLayoutsByTabId']
type PublishedTerminal = NonNullable<PublishedTab['terminal']>
type LeafTest = (leafId: string) => boolean

type FrameBindingsHolds = {
  keepsTerminalLayout: (tabId: string) => boolean
  held: Pick<HeldDrawnTabs, 'isTabHeld'>
}

function sharesATerminal(layout: PublishedWorkspaceLayout): boolean {
  let seen: Set<string> | null = null
  for (const tab of layout.tabs) {
    const panes = tab.terminal?.panes
    if (!panes) {
      continue
    }
    for (const pane of panes) {
      if (!pane.ptyId) {
        continue
      }
      if (!seen) {
        seen = new Set([pane.ptyId])
      } else if (seen.has(pane.ptyId)) {
        return true
      } else {
        seen.add(pane.ptyId)
      }
    }
  }
  return false
}

/** The tree's leaves in order. Null when a build would mint new ids for some of them. */
function keptLeafIds(root: NonNullable<PublishedTerminal['root']>): ReadonlySet<string> | null {
  const leafIds = new Set<string>()
  for (const leafId of collectLayoutLeafIdsInOrder(root)) {
    if (leafIds.has(leafId) || !isTerminalLeafId(leafId)) {
      return null
    }
    leafIds.add(leafId)
  }
  return leafIds.size > 0 ? leafIds : null
}

/** Saved scrollback a build would keep as it is: of these leaves only, and within the session limit. */
function keepsSavedScrollback(
  { buffersByLeafId, scrollbackRefsByLeafId }: TerminalLayoutSnapshot,
  leafIds: ReadonlySet<string>
): boolean {
  if (buffersByLeafId) {
    const buffers = Object.entries(buffersByLeafId)
    if (
      buffers.length === 0 ||
      buffers.some(
        ([leafId, buffer]) =>
          !leafIds.has(leafId) ||
          !isUtf8ByteLengthWithinLimit(buffer, TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT)
      )
    ) {
      return false
    }
  }
  if (scrollbackRefsByLeafId) {
    const refLeafIds = Object.keys(scrollbackRefsByLeafId)
    return refLeafIds.length > 0 && refLeafIds.every((leafId) => leafIds.has(leafId))
  }
  return true
}

/** Undefined when no pane is pending. */
function pendingLeafTest(panes: PublishedTerminal['panes']): LeafTest | undefined {
  const pendingPanes = panes.filter((pane) => isPendingPaneStartStatus(pane.status))
  const pendingLeafIds = new Set(pendingPanes.map((pane) => pane.leafId))
  return pendingLeafIds.size > 0 ? (leafId) => pendingLeafIds.has(leafId) : undefined
}

/** For a tab with the published tree and no scrollback: its titles, bindings and focus need no change. */
function isDrawnAsPublished(
  current: TerminalLayoutSnapshot,
  terminal: PublishedTerminal,
  leafIds: ReadonlySet<string>,
  isLeafPending: LeafTest | undefined
): boolean {
  const bound = current.ptyIdsByLeafId
  if (current.chatLeafId !== terminal.chatLeafId || current.titlesByLeafId || !bound) {
    return false
  }
  const paneByLeafId = new Map<string, PublishedPane>()
  for (const pane of terminal.panes) {
    paneByLeafId.set(pane.leafId, pane)
  }
  let boundCount = 0
  for (const leafId of leafIds) {
    const pane = paneByLeafId.get(leafId)
    if (
      pane?.title !== undefined ||
      bound[leafId] !== pane?.ptyId ||
      current.movedPtyIdsByLeafId?.[leafId] !== pane?.movedPtyId
    ) {
      return false
    }
    boundCount += pane?.ptyId !== undefined ? 1 : 0
  }
  if (Object.keys(bound).length !== boundCount) {
    return false
  }
  const { activeLeafId, expandedLeafId } = current
  const resolvedActiveLeafId = resolvePtyBoundActiveLeafId({
    root: current.root,
    activeLeafId,
    ptyIdsByLeafId: bound,
    isLeafPending
  })
  return (
    resolvedActiveLeafId === activeLeafId &&
    (expandedLeafId === null || (expandedLeafId !== undefined && leafIds.has(expandedLeafId)))
  )
}

function savedScrollbackByLeafId(
  current: TerminalLayoutSnapshot,
  leafIds: ReadonlySet<string>
): Record<string, PaneScrollback> {
  const scrollback: Record<string, PaneScrollback> = {}
  for (const leafId of leafIds) {
    const buffer = current.buffersByLeafId?.[leafId]
    const scrollbackRef = current.scrollbackRefsByLeafId?.[leafId]
    if (buffer !== undefined || scrollbackRef !== undefined) {
      scrollback[leafId] = {
        ...(buffer !== undefined ? { buffer } : {}),
        ...(scrollbackRef !== undefined ? { scrollbackRef } : {})
      }
    }
  }
  return scrollback
}

/** One tab through a build's own per-tab steps (saveTerminalLayout, drawnTerminalTabLayout). Null
 *  where the store alone cannot give the build's inputs: last grids, scrollback a build would
 *  re-read, leaves normalization would re-mint, or buffers over the session limit. */
function projectTabTerminalLayout(
  tab: PublishedTab,
  current: TerminalLayoutSnapshot,
  row: TerminalTab
): TerminalLayoutSnapshot | null {
  const terminal = tab.terminal
  if (!terminal?.root || !current.root || current.lastGridsByLeafId) {
    return null
  }
  const hasPublishedTree = current.root === terminal.root || sameJson(current.root, terminal.root)
  const hasScrollback = Boolean(current.buffersByLeafId || current.scrollbackRefsByLeafId)
  if (hasScrollback && (!hasPublishedTree || row.ptyId !== null)) {
    return null
  }
  const leafIds = keptLeafIds(terminal.root)
  if (!leafIds || !keepsSavedScrollback(current, leafIds)) {
    return null
  }
  const isLeafPending = pendingLeafTest(terminal.panes)
  // Skip untouched tabs without allocating a snapshot or running full normalization.
  if (
    hasPublishedTree &&
    !hasScrollback &&
    isDrawnAsPublished(current, terminal, leafIds, isLeafPending)
  ) {
    return current
  }
  const leaves: Record<string, LayoutLeaf> = {}
  for (const pane of terminal.panes) {
    leaves[pane.leafId] = pickStoredFields(pane, ['ptyId', 'movedPtyId', 'title'])
  }
  const saved = saveTerminalLayout(
    { entityId: tab.entityId, panes: terminal },
    {
      leaves,
      facts: { scrollback: savedScrollbackByLeafId(current, leafIds) },
      view: { panes: { [tab.entityId]: current } }
    }
  )
  const { drawn } = drawnTerminalTabLayout(
    saved,
    (focused) => {
      const liveTitle = shownLiveTitle(tab, focused)
      return liveTitle !== undefined ? { ...row, title: liveTitle } : row
    },
    isLeafPending
  )
  return sameJson(current, drawn) ? current : drawn
}

/** Keep held tabs and return original layouts on no-op. Return null when a tab cannot be projected
 *  directly, or loses the live title it showed, and so requires a workspace build. A tab whose
 *  frames title any pane shows its focused pane's: closing or unbinding the focused pane moves it. */
export function terminalLayoutsWithFrameBindings(
  state: Pick<AppState, 'tabsByWorktree'>,
  layouts: TerminalLayouts,
  workspace: string,
  frame: PublishedWorkspaceLayout,
  holds?: FrameBindingsHolds,
  titles?: FrameTitleChanges
): TerminalLayouts | null {
  if (sharesATerminal(frame)) {
    return null
  }
  const rows = state.tabsByWorktree[workspace]
  const rowById = rows ? new Map(rows.map((row) => [row.id, row])) : null
  const seenEntityIds = new Set<string>()
  const next = recordDraft(layouts)
  const titleUpdates: TerminalTabTitleUpdate[] = []
  const dropped: PublishedTab[] = []
  for (const tab of frame.tabs) {
    if (!tab.terminal) {
      continue
    }
    if (seenEntityIds.has(tab.entityId)) {
      return null
    }
    seenEntityIds.add(tab.entityId)
    const current = layouts[tab.entityId]
    let drawn = current
    const isDrawnHeld = holds
      ? holds.held.isTabHeld(workspace, tab.id) || holds.held.isTabHeld(workspace, tab.entityId)
      : isDrawnTabHeld(workspace, tab.id) || isDrawnTabHeld(workspace, tab.entityId)
    const keepsLayout = holds
      ? holds.keepsTerminalLayout(tab.entityId)
      : isTabPaneTreeHeld(tab.entityId)
    if (!isDrawnHeld && !(keepsLayout && tab.entityId in layouts)) {
      const row = rowById?.get(tab.entityId)
      if (!current || !row) {
        return null
      }
      const projected = projectTabTerminalLayout(tab, current, row)
      if (!projected) {
        return null
      }
      if (projected !== current) {
        next.set(tab.entityId, projected)
      }
      drawn = projected
    }
    const row = rowById?.get(tab.entityId)
    const change = titles && row ? frameTabTitleChange(titles, tab, row, drawn?.activeLeafId) : null
    if (change === 'dropped') {
      dropped.push(tab)
    } else if (change) {
      titleUpdates.push(change)
    }
  }
  if (dropped.length > 0) {
    titles?.dropped.push(...dropped)
    return null
  }
  titles?.updates.push(...titleUpdates)
  return next.finish()
}
