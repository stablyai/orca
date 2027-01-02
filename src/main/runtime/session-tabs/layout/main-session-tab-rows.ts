// session.tabs rows for a workspace main owns: main's projection (its layout under the winning client
// view), plus the live facts main holds (its pages) or the reporting window's view names.

import type { RuntimeMobileSessionSnapshotTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { BrowserPageInventoryEntry } from '#shared/browser/runtime/browser-page-inventory'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import type { WindowWorkspaceView } from '#shared/workspace-layout/workspace-layout-reported-view'
import { placeInMainGroups, withStrayIn } from './main-session-tab-group-placement'
import type { BrowserTabLiveRowFields } from '../../../browser/guest-lifecycle/manager/browser-tab-live-row-fields'

/** Main's projection of the rows (projectSessionTabs): the snapshot minus the runtime's stamps. */
export type MainSessionTabRows = Omit<
  RuntimeMobileSessionTabsSnapshot,
  | 'publicationEpoch'
  | 'snapshotVersion'
  | 'worktreeInstanceId'
  | 'retiredTerminalSurfaces'
  | 'closedTerminalSurfaces'
>

type TerminalRow = Extract<RuntimeMobileSessionSnapshotTab, { type: 'terminal' }>

type MainRowFacts = {
  /** The reporting window's view, when the rows follow the host window. */
  windowView: WindowWorkspaceView | null
  /** The rows the runtime holds for the workspace now. */
  held: RuntimeMobileSessionTabsSnapshot | undefined
  /** Whether a held browser row is a page the runtime runs (client-hosted or offscreen). */
  keepsRuntimePage: (row: BrowserRow) => boolean
  /** Pages the runtime runs (client-hosted, offscreen, or saved and not started): held rows have their live state. */
  runtimePageIds: () => ReadonlySet<string>
  /** Whether main's layout has the page now; a row can still name the closed page it showed last. */
  layoutHasPage: (browserPageId: string) => boolean
  /** A browser tab's live fields from the guests main holds for its pages. */
  livePage: (row: BrowserRow) => BrowserTabLiveRowFields
}

/** The sole pane of a tab: tab-wide title and launch facts are its own. */
export function isTabWide(row: TerminalRow): boolean {
  const root = row.parentLayout?.root
  return root?.type === 'leaf' && root.leafId === row.leafId
}

function withTerminalFacts(row: TerminalRow, facts: MainRowFacts): TerminalRow {
  const tabWide = isTabWide(row)
  const launchDraft =
    isValidTerminalTabId(row.parentTabId) && isTerminalLeafId(row.leafId)
      ? facts.windowView?.launchDrafts?.[makePaneKey(row.parentTabId, row.leafId)]
      : undefined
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

/** A runtime page's held row over main's row; main keeps the tab's id, place, color and pin. */
function withRuntimePage(row: BrowserRow, live: BrowserRow): BrowserRow {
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

/** Main's row with its own page's live fields; only a page with no live guest keeps the saved icon. */
function withOwnPage(row: BrowserRow, live: BrowserTabLiveRowFields): BrowserRow {
  return {
    ...row,
    ...live,
    faviconUrl: 'faviconUrl' in live ? live.faviconUrl : (row.faviconUrl ?? null)
  }
}

/** A browser row's ids: a desktop-saved tab names its page apart from itself, a runtime row by the page. */
function browserIds(row: BrowserRow): string[] {
  return row.browserPageId ? [row.browserWorkspaceId, row.browserPageId] : [row.browserWorkspaceId]
}

/** Main's rows with the live facts it adds. A browser row the runtime runs (client-hosted or
 *  offscreen) takes its held row's live state, any other its pages' live fields; a runtime page
 *  main's layout never lists keeps its row. */
export function withMainRowFacts(
  projected: MainSessionTabRows,
  facts: MainRowFacts
): MainSessionTabRows {
  const heldPages = new Map(
    (facts.held?.tabs ?? []).flatMap((row) =>
      row.type === 'browser' ? browserIds(row).map((id) => [id, row] as const) : []
    )
  )
  let runtimePages: ReadonlySet<string> | undefined
  const runtimeRuns = (row: BrowserRow): boolean => {
    runtimePages ??= facts.runtimePageIds()
    return browserIds(row).some((id) => runtimePages!.has(id))
  }
  const tabs = projected.tabs.map((row): RuntimeMobileSessionSnapshotTab => {
    if (row.type === 'terminal') {
      return withTerminalFacts(row, facts)
    }
    if (row.type !== 'browser') {
      return row
    }
    const held = browserIds(row)
      .map((id) => heldPages.get(id))
      .find((entry) => entry !== undefined)
    return held && runtimeRuns(row)
      ? withRuntimePage(row, held)
      : withOwnPage(row, facts.livePage(row))
  })
  const listed = new Set(
    tabs.flatMap((row) => (row.type === 'browser' ? [row.id, ...browserIds(row)] : [row.id]))
  )
  const kept = (facts.held?.tabs ?? []).filter(
    (row): row is BrowserRow =>
      row.type === 'browser' &&
      ![row.id, ...browserIds(row)].some((id) => listed.has(id)) &&
      facts.keepsRuntimePage(row)
  )
  const reported = facts.windowView?.browserPageInventory
  const elsewhere = new Set(facts.windowView?.browserPagesElsewhere)
  const inventory =
    reported &&
    withOpeningPages(
      reported,
      tabs,
      (row, pageId) => facts.layoutHasPage(pageId) && !elsewhere.has(pageId) && !runtimeRuns(row)
    )
  const rows = { ...projected, tabs, ...(inventory ? { browserPageInventory: inventory } : {}) }
  return kept.length > 0 && facts.held ? withRuntimePages(rows, facts.held, kept) : rows
}

/** The window's pages plus those main's rows list before the window reports them: opening, not gone. */
function withOpeningPages(
  reported: BrowserPageInventoryEntry[],
  tabs: readonly RuntimeMobileSessionSnapshotTab[],
  opensHere: (row: BrowserRow, browserPageId: string) => boolean
): BrowserPageInventoryEntry[] {
  const known = new Set(reported.map((page) => page.browserPageId))
  const opening = tabs.flatMap((row) =>
    row.type === 'browser' &&
    row.browserPageId &&
    !known.has(row.browserPageId) &&
    opensHere(row, row.browserPageId)
      ? [
          {
            browserPageId: row.browserPageId,
            browserWorkspaceId: row.browserWorkspaceId,
            title: row.title,
            url: row.url,
            profileId: row.browserProfileId ?? null,
            loadError: row.loadError ?? null,
            certificateFailure: row.certificateFailure ?? null
          }
        ]
      : []
  )
  return opening.length > 0 ? [...reported, ...opening] : reported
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
