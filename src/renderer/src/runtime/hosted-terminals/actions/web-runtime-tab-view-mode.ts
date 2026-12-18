import { useAppStore } from '../../../store/index'
import { patchTab } from '../../../store/slices/tabs/tab-group-state'
import { patchTerminalTabRow } from '../../../store/slices/tabs/tabs-host-mirroring'
import { locateTerminalTab } from '../../../store/terminals/ownership/terminal-tab-location'
import {
  latestSessionTabsSnapshotByWorktree,
  sessionTabsFreshnessKey
} from '../../web-session-tabs-sync/state'
import {
  forgetViewModePick,
  markViewModePickAccepted
} from '../../web-session-tabs-sync/tab-projection/accepted-view-mode-picks'
import { setWebRuntimeTabProps } from './web-runtime-tab-properties'

type ViewMode = 'terminal' | 'chat'

/** Sends this client's view pick to the host; the host's next snapshot then decides, and a refused pick shows the host's view again. */
export function setWebRuntimeTabViewMode(args: {
  worktreeId: string
  tabId: string
  viewMode: ViewMode
}): void {
  const { worktreeId, tabId, viewMode } = args
  forgetViewModePick(tabId)
  setWebRuntimeTabProps({
    worktreeId,
    tabId,
    viewMode,
    onSettled: (stored, environmentId) => {
      const row = locateTerminalTab(useAppStore.getState().tabsByWorktree, tabId)?.tab
      // A newer pick on this client owns the tab now.
      if (!row || row.viewMode !== viewMode) {
        return
      }
      if (stored) {
        const latest = latestSessionTabsSnapshotByWorktree.get(
          sessionTabsFreshnessKey(environmentId, worktreeId)
        )
        if (latest) {
          markViewModePickAccepted(tabId, latest)
        }
        return
      }
      const hostViewMode = row.hostViewMode
      if (hostViewMode && hostViewMode !== viewMode) {
        useAppStore.setState((state) => ({
          ...patchTab(state.unifiedTabsByWorktree, tabId, { viewMode: hostViewMode }),
          ...patchTerminalTabRow(state.tabsByWorktree, tabId, { viewMode: hostViewMode })
        }))
      }
    }
  })
}
