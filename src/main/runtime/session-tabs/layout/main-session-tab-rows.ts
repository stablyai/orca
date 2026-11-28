// session.tabs rows for a workspace main owns: main's projection (its layout under the winning client
// view), plus the live facts only main or the reporting window holds. No window row is merged in.

import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WindowWorkspaceView } from '../../../../shared/workspace-layout/workspace-layout-reported-view'
import { placeInMainGroups, withStrayIn } from './main-session-tab-group-placement'

/** Main's projection of the rows (projectSessionTabs): the snapshot minus the runtime's stamps. */
export type MainSessionTabRows = Omit<
  RuntimeMobileSessionTabsSnapshot,
  'publicationEpoch' | 'snapshotVersion' | 'worktreeInstanceId' | 'retiredTerminalSurfaces'
>

type TerminalRow = Extract<RuntimeMobileSessionSnapshotTab, { type: 'terminal' }>

export type MainRowFacts = {
  /** The reporting window's view, when the rows follow the host window. */
  windowView: WindowWorkspaceView | null
  /** The rows the runtime holds for the workspace now. */
  held: RuntimeMobileSessionTabsSnapshot | undefined
  /** Whether a held browser row is a page the runtime runs (client-hosted or offscreen). */
  keepsRuntimePage: (row: BrowserRow) => boolean
}

/** The sole pane of a tab: tab-wide title and launch facts are its own. */
export function isTabWide(row: TerminalRow): boolean {
  const root = row.parentLayout?.root
  return root?.type === 'leaf' && root.leafId === row.leafId
}

function withTerminalFacts(row: TerminalRow, facts: MainRowFacts): TerminalRow {
  const tabWide = isTabWide(row)
  const launchDraft = facts.windowView?.launchDrafts?.[makePaneKey(row.parentTabId, row.leafId)]
  return {
    ...row,
    // The window's title sync owns a shown tab's session name; null tells paired desktops it has none.
    ...(tabWide && facts.windowView
      ? { aiVaultTitle: row.aiVaultTitle ?? null, resolvesSessionTitle: true as const }
      : {}),
    ...(launchDraft
      ? { launchDraft: launchDraft.text, launchDraftCreatedAt: launchDraft.createdAt }
      : {})
  }
}

type BrowserRow = Extract<RuntimeMobileSessionSnapshotTab, { type: 'browser' }>

/** A browser row's live page state over main's row; main keeps the tab's id, place, color and pin. */
function withLivePage(row: BrowserRow, live: BrowserRow | undefined): BrowserRow {
  if (!live) {
    return row
  }
  const { color, isPinned, ...page } = live
  return {
    ...page,
    id: row.id,
    browserWorkspaceId: row.browserWorkspaceId,
    ...(row.color !== undefined ? { color: row.color } : color !== undefined ? { color } : {}),
    ...(row.isPinned !== undefined
      ? { isPinned: row.isPinned }
      : isPinned !== undefined
        ? { isPinned }
        : {}),
    isActive: row.isActive
  }
}

/** Main's rows with the live facts it adds. A browser row takes its page's live state from the
 *  window's report, else from the runtime's own row; a page the runtime runs (client-hosted or
 *  offscreen) that main's layout never lists keeps its row. */
export function withMainRowFacts(
  projected: MainSessionTabRows,
  facts: MainRowFacts
): MainSessionTabRows {
  const windowPages = new Map(
    // COMPAT(layout-owner): the window's live page state until main reads its own pages.
    (facts.windowView?.browserRows ?? []).map((row) => [row.browserWorkspaceId, row])
  )
  const heldPages = new Map(
    (facts.held?.tabs ?? []).flatMap((row) =>
      row.type === 'browser' ? [[row.browserWorkspaceId, row] as const] : []
    )
  )
  const tabs = projected.tabs.map((row): RuntimeMobileSessionSnapshotTab => {
    if (row.type === 'terminal') {
      return withTerminalFacts(row, facts)
    }
    return row.type === 'browser'
      ? withLivePage(
          row,
          windowPages.get(row.browserWorkspaceId) ?? heldPages.get(row.browserWorkspaceId)
        )
      : row
  })
  const listed = new Set(
    tabs.flatMap((row) => (row.type === 'browser' ? [row.browserWorkspaceId, row.id] : [row.id]))
  )
  const kept = (facts.held?.tabs ?? []).filter(
    (row): row is BrowserRow =>
      row.type === 'browser' &&
      !listed.has(row.id) &&
      !listed.has(row.browserWorkspaceId) &&
      facts.keepsRuntimePage(row)
  )
  const inventory = facts.windowView?.browserPageInventory
  const rows = { ...projected, tabs, ...(inventory ? { browserPageInventory: inventory } : {}) }
  return kept.length > 0 && facts.held ? withRuntimePages(rows, facts.held, kept) : rows
}

/** Runtime pages after the row they followed in the held rows (first when none), as placeInMainGroups places them, in the group they stood in (else the active one). */
function withRuntimePages(
  rows: MainSessionTabRows,
  held: RuntimeMobileSessionTabsSnapshot,
  kept: readonly BrowserRow[]
): MainSessionTabRows {
  const keptIds = new Set(kept.map((row) => row.id))
  const tabs = [...rows.tabs]
  held.tabs.forEach((row, index) => {
    if (!keptIds.has(row.id)) {
      return
    }
    const after = held.tabs
      .slice(0, index)
      .toReversed()
      .find((previous) => tabs.some((entry) => entry.id === previous.id))
    tabs.splice(after ? tabs.findIndex((entry) => entry.id === after.id) + 1 : 0, 0, {
      ...row,
      isActive: false
    })
  })
  const groups = rows.tabGroups ?? []
  if (groups.length === 0) {
    return { ...rows, tabs }
  }
  const placement = placeInMainGroups(groups, held.tabGroups ?? [], keptIds)
  const active = Math.max(
    placement.groups.findIndex((group) => group.id === rows.activeGroupId),
    0
  )
  return { ...rows, tabs, tabGroups: withStrayIn(placement.groups, placement.stray, active) }
}
