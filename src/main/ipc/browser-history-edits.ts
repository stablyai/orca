import {
  filterBrowserHistory,
  removalCovers,
  type BrowserHistoryEdit,
  type BrowserHistoryRemoval,
  type BrowserHistoryRows
} from '#shared/workspace-session/browser-history-edit'
import { normalizeWorkspaceDocHistoryEntries } from '#shared/workspace-session/workspace-doc-history'
import { normalizeBrowserHistoryEntries } from '#shared/workspace-session/workspace-session-browser-history'
import type { WorkspaceSessionPatch } from '#shared/workspace-session/workspace-session-state-types'
import { broadcastToFullWindowsOrFallback } from '../host/full-window-broadcast-port'
import type { Store } from '../persistence/loading-store/store'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { SessionSenderResolver } from './session-write-trace'

const LATE_SAVE_MS = 60_000
type RecentRemoval = {
  removal: BrowserHistoryRemoval
  windowKey: string
  receivedAt: number
  dropped: BrowserHistoryRows
}

function joinHistory(parts: BrowserHistoryRows[]): BrowserHistoryRows {
  return {
    browserUrlHistory: normalizeBrowserHistoryEntries(parts.flatMap((p) => p.browserUrlHistory)),
    workspaceDocHistory: normalizeWorkspaceDocHistoryEntries(
      parts.flatMap((p) => p.workspaceDocHistory)
    )
  }
}

/** Carries one window's history removals and undos into the saved session and the other windows. */
export function registerBrowserHistoryEdits(
  store: Pick<Store, 'getWorkspaceSession'>,
  ipc: IpcHandleRegistrar,
  resolveSender: SessionSenderResolver,
  isFenced: () => boolean,
  save: (windowKey: string, rows: BrowserHistoryRows) => void
) {
  let recent: RecentRemoval[] = []
  const isRecent = ({ receivedAt }: RecentRemoval): boolean =>
    Date.now() - receivedAt < LATE_SAVE_MS
  const publish = (
    windowKey: string,
    saved: BrowserHistoryRows,
    edit: BrowserHistoryEdit
  ): void => {
    save(windowKey, saved)
    broadcastToFullWindowsOrFallback(null, 'session:browser-history-edited', edit)
  }

  ipc.handle('session:edit-browser-history', (event, edit: BrowserHistoryEdit) => {
    const windowKey = resolveSender(event)?.windowKey
    if (!windowKey || isFenced()) {
      return
    }
    const { browserUrlHistory = [], workspaceDocHistory = [] } = store.getWorkspaceSession()
    const saved = { browserUrlHistory, workspaceDocHistory }
    if ('removed' in edit) {
      const { removed: removal } = edit
      const dropped = filterBrowserHistory(saved, (row) => removalCovers(removal, row))
      recent = [...recent.filter(isRecent), { removal, windowKey, receivedAt: Date.now(), dropped }]
      publish(
        windowKey,
        filterBrowserHistory(saved, (row) => !removalCovers(removal, row)),
        edit
      )
      return
    }
    const rows = [...edit.restored.browserUrlHistory, ...edit.restored.workspaceDocHistory]
    const undone = recent.filter(({ removal }) => rows.some((row) => removalCovers(removal, row)))
    recent = recent.filter((entry) => !undone.includes(entry))
    // Rows that only another window listed went with the removal, so they come back with it.
    const restored = joinHistory([edit.restored, ...undone.map(({ dropped }) => dropped)])
    publish(windowKey, joinHistory([restored, saved]), { restored })
  })

  return {
    /** A save without the rows that another window removed while this one was on its way. */
    withoutRemoved: <T extends WorkspaceSessionPatch>(patch: T, windowKey: string | null): T => {
      const others = recent.filter((entry) => entry.windowKey !== windowKey && isRecent(entry))
      return filterBrowserHistory(
        patch,
        (row) => !others.some(({ removal }) => removalCovers(removal, row))
      )
    }
  }
}
