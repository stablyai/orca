// What a flush's builds keep as the window drew it, for one frame source.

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
  const isRemote =
    source.target.kind === 'environment' || Boolean(source.subscribeParams?.environmentId)
  return {
    keepsTerminalLayout: isTabPaneTreeHeld,
    held: eitherHeld(WINDOW_HELD, source.heldTabs),
    hidesHosted: isRemote ? 'desktopOnly' : hostedTabsHiddenBy(source.target),
    bindsRows: isRemote,
    draftsOnArrivalOnly: isRemote,
    newRowFields: (tabId) => {
      const fields = takeTabRowFields(tabId)
      if (fields) {
        rowFieldsTaken.set(tabId, fields)
      }
      return fields
    }
  }
}
