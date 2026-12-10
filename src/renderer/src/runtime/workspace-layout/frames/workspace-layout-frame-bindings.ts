// Apply pane-tree and binding-only changes directly to known terminal tabs, resolving focus and normalization like full builds; fall back when direct patching cannot reproduce a build.
// Every tab is compared, not only those the frame changed: a pane's own binding write can run ahead of the frames, and a build replaces it.

import { normalizeTerminalLayoutSnapshot } from '../../../components/terminal-pane/layout/terminal-layout-normalization'
import {
  isPendingPaneStartStatus,
  resolvePtyBoundActiveLeafId
} from '../../../components/terminal-pane/layout/ownership/terminal-layout-active-leaf'
import type { AppState } from '@/store/types'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import { shownLiveTitle } from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import { isTerminalLeafId } from '../../../../../shared/workspace-layout/stable-pane-id'
import { TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT } from '../../../../../shared/terminal/replay/terminal-scrollback-limits'
import { isUtf8ByteLengthWithinLimit } from '../../../../../shared/text/utf8-byte-limits'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { sanitizeTerminalLayoutPaneTitles } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-title-sanitization'
import type {
  PublishedPane,
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'

type TerminalLayouts = AppState['terminalLayoutsByTabId']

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

function projectTabTerminalLayout(
  tab: PublishedTab,
  current: TerminalLayoutSnapshot,
  row: TerminalTab
): TerminalLayoutSnapshot | null {
  const terminal = tab.terminal
  if (!terminal?.root || !current.root || current.lastGridsByLeafId) {
    return null
  }
  const rootMatches = current.root === terminal.root || sameJson(current.root, terminal.root)
  const hasScrollback = Boolean(current.buffersByLeafId || current.scrollbackRefsByLeafId)
  if (hasScrollback && (!rootMatches || row.ptyId !== null)) {
    return null
  }
  const leafIds = collectLayoutLeafIdsInOrder(terminal.root)
  if (leafIds.length === 0) {
    return null
  }
  const leafIdSet = new Set<string>()
  for (const leafId of leafIds) {
    if (leafIdSet.has(leafId) || !isTerminalLeafId(leafId)) {
      return null
    }
    leafIdSet.add(leafId)
  }
  if (current.buffersByLeafId) {
    const bufferEntries = Object.entries(current.buffersByLeafId)
    if (
      bufferEntries.length === 0 ||
      bufferEntries.some(
        ([leafId, buffer]) =>
          !leafIdSet.has(leafId) ||
          !isUtf8ByteLengthWithinLimit(buffer, TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT)
      )
    ) {
      return null
    }
  }
  if (current.scrollbackRefsByLeafId) {
    const refKeys = Object.keys(current.scrollbackRefsByLeafId)
    if (refKeys.length === 0 || refKeys.some((leafId) => !leafIdSet.has(leafId))) {
      return null
    }
  }

  const paneByLeafId = new Map<string, PublishedPane>()
  let pendingLeafIds: Set<string> | undefined
  for (const pane of terminal.panes) {
    paneByLeafId.set(pane.leafId, pane)
    if (isPendingPaneStartStatus(pane.status)) {
      pendingLeafIds ??= new Set()
      pendingLeafIds.add(pane.leafId)
    }
  }
  const isLeafPending = pendingLeafIds ? (leafId: string) => pendingLeafIds.has(leafId) : undefined

  // Skip untouched tabs without allocating a snapshot or running full normalization.
  if (
    rootMatches &&
    !hasScrollback &&
    current.chatLeafId === terminal.chatLeafId &&
    !current.titlesByLeafId &&
    current.ptyIdsByLeafId !== undefined
  ) {
    const bound = current.ptyIdsByLeafId
    let expectedBoundCount = 0
    let matches = true
    for (const leafId of leafIds) {
      const pane = paneByLeafId.get(leafId)
      if (pane?.title !== undefined) {
        matches = false
        break
      }
      if (pane?.ptyId !== undefined) {
        expectedBoundCount += 1
      }
      if (bound[leafId] !== pane?.ptyId) {
        matches = false
        break
      }
    }
    if (matches && Object.keys(bound).length === expectedBoundCount) {
      const activeLeafId = resolvePtyBoundActiveLeafId({
        root: current.root,
        activeLeafId: current.activeLeafId,
        ptyIdsByLeafId: bound,
        isLeafPending
      })
      if (
        activeLeafId === current.activeLeafId &&
        (current.expandedLeafId === null ||
          (current.expandedLeafId !== undefined && leafIdSet.has(current.expandedLeafId)))
      ) {
        return current
      }
    }
  }

  const ptyIdsByLeafId: Record<string, string> = {}
  let titlesByLeafId: Record<string, string> | undefined
  for (const leafId of leafIds) {
    const pane = paneByLeafId.get(leafId)
    if (!pane) {
      continue
    }
    if (pane.ptyId !== undefined) {
      ptyIdsByLeafId[leafId] = pane.ptyId
    }
    if (pane.title !== undefined) {
      titlesByLeafId ??= {}
      titlesByLeafId[leafId] = pane.title
    }
  }
  const savedActiveLeafId =
    current.activeLeafId !== undefined &&
    (current.activeLeafId === null || leafIdSet.has(current.activeLeafId))
      ? current.activeLeafId
      : (leafIds[0] ?? null)
  const savedExpandedLeafId =
    current.expandedLeafId && leafIdSet.has(current.expandedLeafId) ? current.expandedLeafId : null
  const saved: TerminalLayoutSnapshot = {
    root: terminal.root,
    activeLeafId: savedActiveLeafId,
    expandedLeafId: savedExpandedLeafId,
    ...(terminal.chatLeafId !== undefined ? { chatLeafId: terminal.chatLeafId } : {}),
    ptyIdsByLeafId,
    ...(current.buffersByLeafId ? { buffersByLeafId: current.buffersByLeafId } : {}),
    ...(current.scrollbackRefsByLeafId
      ? { scrollbackRefsByLeafId: current.scrollbackRefsByLeafId }
      : {}),
    ...(titlesByLeafId ? { titlesByLeafId } : {})
  }
  const normalized = normalizeTerminalLayoutSnapshot(
    saved,
    isLeafPending ? { isLeafPending } : undefined
  ).snapshot
  const liveTitle = shownLiveTitle(tab, current.activeLeafId)
  const sanitized = normalized.titlesByLeafId
    ? sanitizeTerminalLayoutPaneTitles(
        normalized,
        liveTitle !== undefined ? { ...row, title: liveTitle } : row
      )
    : normalized
  const activeLeafId = sanitized.root
    ? resolvePtyBoundActiveLeafId({
        root: sanitized.root,
        activeLeafId: sanitized.activeLeafId,
        ptyIdsByLeafId: sanitized.ptyIdsByLeafId,
        isLeafPending
      })
    : sanitized.activeLeafId
  const resolved =
    activeLeafId === sanitized.activeLeafId ? sanitized : { ...sanitized, activeLeafId }
  return sameJson(current, resolved) ? current : resolved
}

/** Keep held tabs and return original layouts on no-op. Return null when a tab cannot be projected directly and requires a workspace build. */
export function terminalLayoutsWithFrameBindings(
  state: Pick<AppState, 'tabsByWorktree'>,
  layouts: TerminalLayouts,
  workspace: string,
  frame: PublishedWorkspaceLayout,
  holds?: FrameBindingsHolds
): TerminalLayouts | null {
  if (sharesATerminal(frame)) {
    return null
  }
  const rows = state.tabsByWorktree[workspace]
  const rowById = rows ? new Map(rows.map((row) => [row.id, row])) : null
  const seenEntityIds = new Set<string>()
  const next = recordDraft(layouts)
  for (const tab of frame.tabs) {
    if (!tab.terminal) {
      continue
    }
    if (seenEntityIds.has(tab.entityId)) {
      return null
    }
    seenEntityIds.add(tab.entityId)
    const isDrawnHeld = holds
      ? holds.held.isTabHeld(workspace, tab.id) || holds.held.isTabHeld(workspace, tab.entityId)
      : isDrawnTabHeld(workspace, tab.id) || isDrawnTabHeld(workspace, tab.entityId)
    if (isDrawnHeld) {
      continue
    }
    const keepsLayout = holds
      ? holds.keepsTerminalLayout(tab.entityId)
      : isTabPaneTreeHeld(tab.entityId)
    const current = layouts[tab.entityId]
    if (keepsLayout && tab.entityId in layouts) {
      continue
    }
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
  }
  return next.finish()
}
