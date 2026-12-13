import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

export type PtyGridSize = { cols: number; rows: number }

// Use the historical default for headless terminals no window has measured (#1707).
export const UNMEASURED_PTY_SIZE: PtyGridSize = { cols: 120, rows: 40 }

/** The grids windows last measured for each tab group, and for a workspace shown as one group. */
export type WorkspaceViewGrids = {
  byGroupId?: Record<string, PtyGridSize>
  singleGroup?: PtyGridSize
}

/** `startGridUnmeasured`: nothing measured this pane, so its start must not become its saved grid. */
export type FirstSize = PtyGridSize & { startGridUnmeasured?: true }

export type FirstSizePane = {
  workspaceId: string
  tabId?: string
  leafId?: string
  /** The group a new tab joins; an existing tab's own group wins in the layout-owner build. */
  groupId?: string
  initialSize?: PtyGridSize
}

function isMeasured(size: PtyGridSize | undefined): size is PtyGridSize {
  return (
    size !== undefined &&
    Number.isInteger(size.cols) &&
    Number.isInteger(size.rows) &&
    size.cols > 0 &&
    size.rows > 0
  )
}

/** Every start path's first grid: the caller's size, else the pane's last grid, else its workspace view's, else the default. */
export function firstSizeFor(
  session: WorkspaceSessionState | null | undefined,
  pane: FirstSizePane,
  views: WorkspaceViewGrids
): FirstSize {
  const groups = session?.tabGroups?.[pane.workspaceId] ?? []
  const { tabId, leafId } = pane
  const ownGroupId =
    ORCA_LAYOUT_OWNER_IS_MAIN && tabId
      ? groups.find((group) => group.tabOrder.includes(tabId))?.id
      : undefined
  const groupId = ownGroupId ?? pane.groupId
  const lastGrid =
    ORCA_LAYOUT_OWNER_IS_MAIN && tabId && leafId
      ? session?.terminalLayoutsByTabId?.[tabId]?.lastGridsByLeafId?.[leafId]
      : undefined
  const candidates = [
    pane.initialSize,
    lastGrid,
    groupId ? views.byGroupId?.[groupId] : undefined,
    groups.length <= 1 ? views.singleGroup : undefined
  ]
  return candidates.find(isMeasured) ?? { ...UNMEASURED_PTY_SIZE, startGridUnmeasured: true }
}
