// What a flush's builds keep as the window drew it, for one frame source.

import {
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isWorkspaceOwnedByThisWindow,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { eitherHeld } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'
import { takeTabRowFields } from '../intents/layout-owner-pane-intents'
import { isDrawnGroupLayoutHeld, isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'
import { hostedTabsHiddenBy } from './other-desktop-browser-tabs'
import type { LayoutFrameSource } from './layout-frame-stream'
import type { LayoutFrameBuildHolds } from './workspace-layout-frame-builds'

const WINDOW_HELD = { isTabHeld: isDrawnTabHeld, isGroupLayoutHeld: isDrawnGroupLayoutHeld }

/** `rowFieldsTaken` collects the window's own fields each new row took. */
export function layoutFrameSourceHolds(
  source: LayoutFrameSource,
  rowFieldsTaken: Map<string, Partial<TerminalTab>>
): LayoutFrameBuildHolds {
  const environmentId =
    source.target.kind === 'environment'
      ? source.target.environmentId
      : source.subscribeParams?.environmentId
  const isRemote = Boolean(environmentId)
  const hostId = environmentId ? toRuntimeExecutionHostId(environmentId) : null
  return {
    keepsTerminalLayout: isTabPaneTreeHeld,
    held: eitherHeld(WINDOW_HELD, source.heldTabs),
    hidesHosted: isRemote ? 'desktopOnly' : hostedTabsHiddenBy(source.target),
    bindsRows: isRemote,
    draftsOnArrivalOnly: isRemote,
    arrivingFiles: source.arrivingFiles,
    isShownInAnotherWindow: (key, isFileElsewhere) =>
      isShownInAnotherWindow(key, hostId, isFileElsewhere),
    newRowFields: (tabId) => {
      const fields = takeTabRowFields(tabId)
      if (fields) {
        rowFieldsTaken.set(tabId, fields)
      }
      return fields
    }
  }
}

/** Another window shows the workspace, or some of its tabs. `isFileElsewhere`: what the frame says of one file. */
export function isShownInAnotherWindow(
  key: string,
  hostId: ExecutionHostId | null,
  isFileElsewhere?: boolean
): boolean {
  const { splitByWorkspace } = getWindowOwnershipSnapshot()
  return (
    // Until it knows the owners, a second window counts every workspace as not its own.
    (hasWindowOwnershipSnapshotHydrated() && !isWorkspaceOwnedByThisWindow(key, hostId)) ||
    // Frames tell of a tab's move to another window before the ownership does.
    (isFileElsewhere ??
      Boolean(splitByWorkspace?.[workspaceIdentityForRenderer(key, hostId)]?.length))
  )
}
