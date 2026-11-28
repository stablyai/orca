// session.tabs rows for a workspace main owns: main's projection (its layout under the winning client
// view), plus the live facts only main or the reporting window holds. No window row is merged in.

import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WindowWorkspaceView } from '../../../../shared/workspace-layout/workspace-layout-reported-view'

/** Main's projection of the rows (projectSessionTabs): the snapshot minus the runtime's stamps. */
export type MainSessionTabRows = Omit<
  RuntimeMobileSessionTabsSnapshot,
  'publicationEpoch' | 'snapshotVersion' | 'worktreeInstanceId' | 'retiredTerminalSurfaces'
>

type TerminalRow = Extract<RuntimeMobileSessionSnapshotTab, { type: 'terminal' }>

export type MainRowFacts = {
  /** The reporting window's view, when the rows follow the host window. */
  windowView: WindowWorkspaceView | null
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

/** Main's rows with the live facts it adds; browser rows take the window's live page state. */
export function withMainRowFacts(
  projected: MainSessionTabRows,
  facts: MainRowFacts
): MainSessionTabRows {
  const browserRows = new Map(
    (facts.windowView?.browserRows ?? []).map((row) => [row.browserWorkspaceId, row])
  )
  const tabs = projected.tabs.map((row): RuntimeMobileSessionSnapshotTab => {
    if (row.type === 'terminal') {
      return withTerminalFacts(row, facts)
    }
    const live = row.type === 'browser' ? browserRows.get(row.browserWorkspaceId) : undefined
    // TEMPORARY: live page state (favicon, audio, certificate) until main reads its own pages.
    return live ? { ...live, id: row.id, isActive: row.isActive } : row
  })
  const inventory = facts.windowView?.browserPageInventory
  return { ...projected, tabs, ...(inventory ? { browserPageInventory: inventory } : {}) }
}
