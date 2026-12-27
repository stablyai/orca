import type { AllTabFrames } from '../publication/all-tab-frames'
import type {
  SessionTabLists,
  SessionTabListsDeps
} from '../publication/session-tab-lists-contract'
import type { SessionPtyRecordsRefresh } from '../restoration/session-pty-records-refresh'
import { SessionTabsInventoryReader } from './session-tabs-inventory'
import type { SessionTabsInventoryPublication } from './session-tabs-inventory-publication'

/** Reads every workspace's tab list, after bringing back the ones no window has published. */
export function createSessionTabsInventory(
  { records, sessions }: Pick<SessionTabListsDeps, 'records' | 'sessions'>,
  tabs: SessionTabLists,
  publication: SessionTabsInventoryPublication,
  allFrames: AllTabFrames,
  ptyRecords: SessionPtyRecordsRefresh
): SessionTabsInventoryReader {
  return new SessionTabsInventoryReader(publication, {
    getKnownWorktreeIds: () => sessions.getKnownWorkspaceSessionWorktreeIds(),
    hydrateRows: (...rows) => tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(...rows),
    refreshPtyRecords: () => ptyRecords.refresh(),
    restoreLiveRows: () => tabs.pairedRendererTerminals.restoreLive(null),
    collectFrames: (clientNavigationId, { includeAgentSenders, ...options }) =>
      allFrames.collect(
        () => tabs.mobileSessionTabsByWorktree.values(),
        includeAgentSenders,
        clientNavigationId,
        { ...options, coalesce: true }
      ),
    knowsHostOutside: (hostIds) => records.terminalHostScope.knowsHostOutside(hostIds),
    republishAll: () => {
      if (tabs.mobileSessionTabListeners.size > 0) {
        for (const worktreeId of tabs.mobileSessionTabsByWorktree.keys()) {
          tabs.sessionTabsPublication.schedule(worktreeId)
        }
      }
    }
  })
}
