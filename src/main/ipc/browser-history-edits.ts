import {
  filterBrowserHistory,
  removalCovers,
  type BrowserHistoryEdit,
  type BrowserHistoryRemoval,
  type BrowserHistoryRow,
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
// A save can also carry a visit main never saw; by now that window has applied the removal itself.
const UNSEEN_VISIT_MS = 5_000
type RecentRemoval = {
  removal: BrowserHistoryRemoval
  windowKey: string
  receivedAt: number
  dropped: BrowserHistoryRows
  droppedPages: ReadonlySet<string>
}

function joinHistory(parts: BrowserHistoryRows[]): BrowserHistoryRows {
  return {
    browserUrlHistory: normalizeBrowserHistoryEntries(parts.flatMap((p) => p.browserUrlHistory)),
    workspaceDocHistory: normalizeWorkspaceDocHistoryEntries(
      parts.flatMap((p) => p.workspaceDocHistory)
    )
  }
}

function pageKey(row: BrowserHistoryRow): string {
  return 'docLocation' in row
    ? JSON.stringify([row.docLocation.worktreeId, row.docLocation.filePath])
    : row.normalizedUrl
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
  const savedHistory = (): BrowserHistoryRows => {
    const { browserUrlHistory = [], workspaceDocHistory = [] } = store.getWorkspaceSession()
    return { browserUrlHistory, workspaceDocHistory }
  }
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
    const saved = savedHistory()
    if ('removed' in edit) {
      const { removed: removal } = edit
      const dropped = filterBrowserHistory(saved, (row) => removalCovers(removal, row))
      // Undo of a clear has no time limit, so each window's newest clear outlives LATE_SAVE_MS.
      const canStillUndo = (entry: RecentRemoval): boolean =>
        'since' in entry.removal && !('since' in removal && entry.windowKey === windowKey)
      recent = recent.filter((entry) => isRecent(entry) || canStillUndo(entry))
      const removedUrls = dropped.browserUrlHistory.map(pageKey)
      const droppedPages = new Set([...removedUrls, ...dropped.workspaceDocHistory.map(pageKey)])
      recent.push({ removal, windowKey, receivedAt: Date.now(), dropped, droppedPages })
      publish(
        windowKey,
        filterBrowserHistory(saved, (row) => !removalCovers(removal, row)),
        'since' in removal ? { removed: removal, removedUrls } : { removed: removal }
      )
      return
    }
    const { removalId } = edit.restored
    const undone = recent.filter(({ removal }) => removal.id === removalId)
    recent = recent.filter((entry) => !undone.includes(entry))
    // Rows that only another window listed went with the removal, so they come back with it.
    const restored = joinHistory([edit.restored, ...undone.map(({ dropped }) => dropped)])
    publish(windowKey, joinHistory([restored, saved]), {
      restored: { ...restored, removalId }
    })
  })

  return {
    /** A save without the rows that another window removed while this one was on its way. */
    withoutRemoved: <T extends WorkspaceSessionPatch>(patch: T, windowKey: string | null): T => {
      const others = recent.filter((entry) => entry.windowKey !== windowKey && isRecent(entry))
      if (others.length === 0) {
        return patch
      }
      // After that, only pages a removal took out can be stale; an import of other old pages is new.
      const isRemoved = (row: BrowserHistoryRow): boolean =>
        others.some(
          ({ removal, droppedPages, receivedAt }) =>
            removalCovers(removal, row) &&
            (droppedPages.has(pageKey(row)) || Date.now() - receivedAt < UNSEEN_VISIT_MS)
        )
      // A saved row that a removal covers came back through the Undo of another removal.
      const { browserUrlHistory, workspaceDocHistory } = savedHistory()
      const restoredPages = new Set(
        [...browserUrlHistory, ...workspaceDocHistory].filter(isRemoved).map(pageKey)
      )
      return filterBrowserHistory(
        patch,
        (row) => !isRemoved(row) || restoredPages.has(pageKey(row))
      )
    }
  }
}
