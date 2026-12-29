import {
  filterBrowserHistory,
  removalCovers,
  type BrowserHistoryEdit,
  type BrowserHistoryRemoval,
  type BrowserHistoryRequest,
  type BrowserHistoryRow,
  type BrowserHistoryRows,
  type RemovedBrowserHistory
} from '#shared/workspace-session/browser-history-edit'
import {
  MAX_WORKSPACE_DOC_HISTORY_ENTRIES,
  normalizeWorkspaceDocHistoryEntries
} from '#shared/workspace-session/workspace-doc-history'
import {
  MAX_BROWSER_HISTORY_ENTRIES,
  normalizeBrowserHistoryEntries
} from '#shared/workspace-session/workspace-session-browser-history'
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
  receivedTick: number
  awaiting?: Set<string>
  undone?: boolean
  dropped?: {
    urls: Map<string, BrowserHistoryRows['browserUrlHistory'][number]>
    docs: Map<string, BrowserHistoryRows['workspaceDocHistory'][number]>
  }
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

function byPage<R extends BrowserHistoryRow>(rows: R[]): Map<string, R> {
  return new Map(rows.map((row) => [pageKey(row), row]))
}

function capture(entry: RecentRemoval, rows: BrowserHistoryRows): void {
  const merge = <R extends BrowserHistoryRow>(
    pages: Map<string, R>,
    pending: R[],
    limit: number
  ): Map<string, R> => {
    for (const row of pending) {
      const key = pageKey(row)
      const previous = pages.get(key)
      if (
        (!previous || row.lastVisitedAt > previous.lastVisitedAt) &&
        removalCovers(entry.removal, row)
      ) {
        pages.set(key, row)
      }
    }
    return pages.size <= limit
      ? pages
      : byPage(
          [...pages.values()].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt).slice(0, limit)
        )
  }
  const { dropped } = entry
  if (dropped) {
    dropped.urls = merge(dropped.urls, rows.browserUrlHistory, MAX_BROWSER_HISTORY_ENTRIES)
    dropped.docs = merge(dropped.docs, rows.workspaceDocHistory, MAX_WORKSPACE_DOC_HISTORY_ENTRIES)
  }
}

// A busy peer may report after Undo. Later removals take their share and can be undone in turn.
function replayCapture(
  recent: RecentRemoval[],
  entry: RecentRemoval,
  captured: RemovedBrowserHistory
): RemovedBrowserHistory {
  let restored = filterBrowserHistory(captured, (row) => removalCovers(entry.removal, row))
  for (const next of recent.slice(recent.indexOf(entry) + 1)) {
    if (!restored.browserUrlHistory.length && !restored.workspaceDocHistory.length) {
      break
    }
    if (!next.undone) {
      capture(next, restored)
      restored = filterBrowserHistory(restored, (row) => !removalCovers(next.removal, row))
    }
  }
  return restored
}

type ImportedVisits = Map<string, { at: number; windowKey: string }>

function createVisitFilter(
  others: RecentRemoval[],
  imported: ImportedVisits,
  checkpoint: string | null
) {
  const now = Date.now()
  const tick = performance.now()
  return <R extends BrowserHistoryRow>(rows: R[], saved: () => R[]): R[] => {
    let restored: Map<string, R> | undefined
    const kept: R[] = []
    let pending: Map<RecentRemoval, BrowserHistoryRows> | undefined
    for (const row of rows) {
      // If the clock moved back, only a visit within the elapsed time could be new.
      const removes = ({ removal, dropped, receivedAt, receivedTick }: RecentRemoval): boolean => {
        if (!removalCovers(removal, row)) {
          return false
        }
        const old =
          now >= receivedAt
            ? row.lastVisitedAt <= receivedAt
            : now - row.lastVisitedAt > Math.ceil(tick - receivedTick)
        if (row.lastVisitedAt > now || old) {
          return true
        }
        const pages = 'normalizedUrl' in row ? dropped?.urls : dropped?.docs
        return pages?.get(pageKey(row))?.lastVisitedAt === row.lastVisitedAt
      }
      if (
        !others.some(removes) ||
        ('normalizedUrl' in row && imported.get(row.normalizedUrl)?.at === row.lastVisitedAt)
      ) {
        kept.push(row)
        continue
      }
      // A reload before the Clear arrives leaves the checkpoint as the only copy for Undo.
      // A completed Clear can also match old dates on visits imported since then.
      const removed =
        checkpoint &&
        others.find(
          (entry) => (!entry.awaiting || entry.awaiting.has(checkpoint)) && removes(entry)
        )
      if (removed && removed.awaiting && removed.dropped) {
        pending ??= new Map()
        const snapshot: BrowserHistoryRows = pending.get(removed) ?? {
          browserUrlHistory: [],
          workspaceDocHistory: []
        }
        if ('docLocation' in row) {
          snapshot.workspaceDocHistory.push(row)
        } else {
          snapshot.browserUrlHistory.push(row)
        }
        pending.set(removed, snapshot)
      }
      // An Undo or import may have brought back a different visit to the same page.
      restored ??= byPage(saved())
      const current = restored.get(pageKey(row))
      if (current) {
        kept.push(current.lastVisitedAt === row.lastVisitedAt ? row : current)
      }
    }
    pending?.forEach((rows, entry) => capture(entry, rows))
    return kept
  }
}

function historyReaders(resolveSender: SessionSenderResolver, removals: () => RecentRemoval[]) {
  const readers = new Set<string>()
  const readSender: SessionSenderResolver = (event) => {
    const sender = resolveSender(event)
    const key = sender?.windowKey
    const contents = event?.sender
    if (key && typeof contents?.once === 'function' && !readers.has(key)) {
      readers.add(key)
      // A reload keeps the WebContents but loses its Undo and any unapplied broadcasts.
      const retire = (): void => {
        contents.off?.('destroyed', retire)
        contents.off?.('did-navigate', retire)
        contents.off?.('render-process-gone', retire)
        readers.delete(key)
        for (const entry of removals()) {
          entry.awaiting?.delete(key)
          if (entry.windowKey === key) {
            entry.dropped = undefined
          }
        }
      }
      contents.once('destroyed', retire)
      contents.once('did-navigate', retire)
      contents.once('render-process-gone', retire)
    }
    return sender
  }
  return { readers, readSender }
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
  const { readers, readSender } = historyReaders(resolveSender, () => recent)
  let imported: ImportedVisits = new Map()
  const isRecent = ({ receivedAt }: RecentRemoval): boolean =>
    Date.now() - receivedAt < LATE_SAVE_MS
  const active = (entry: RecentRemoval): boolean =>
    isRecent(entry) || ('since' in entry.removal && Boolean(entry.dropped || entry.awaiting?.size))
  const firstReplayRemoval = (): number => {
    const undo = recent.findIndex((entry) => entry.undone && active(entry))
    return undo === -1 ? recent.length : undo + 1
  }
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

  // A peer can import and save a visit while the Clear broadcast is still in transit.
  const forgetCapturedImports = (
    windowKey: string,
    entry: RecentRemoval,
    rows: BrowserHistoryRows
  ): void => {
    if (!imported.size) {
      return
    }
    const removed = new Map<string, number>()
    for (const row of rows.browserUrlHistory) {
      const source = imported.get(row.normalizedUrl)
      if (
        source?.windowKey === windowKey &&
        source.at === row.lastVisitedAt &&
        removalCovers(entry.removal, row)
      ) {
        imported.delete(row.normalizedUrl)
        removed.set(row.normalizedUrl, row.lastVisitedAt)
      }
    }
    if (removed.size) {
      const saved = savedHistory()
      const kept = saved.browserUrlHistory.filter(
        (row) => removed.get(row.normalizedUrl) !== row.lastVisitedAt
      )
      if (kept.length !== saved.browserUrlHistory.length) {
        save(windowKey, { ...saved, browserUrlHistory: kept })
      }
    }
  }

  ipc.handle('session:edit-browser-history', (event, request: BrowserHistoryRequest) => {
    const windowKey = readSender(event)?.windowKey
    if (!windowKey || isFenced()) {
      return
    }
    let edit = request
    if ('captured' in edit) {
      const { captured } = edit
      const entry = recent.find(({ removal }) => removal.id === captured.removalId)
      if (!entry || !('since' in entry.removal) || entry.windowKey === windowKey) {
        return
      }
      entry.awaiting?.delete(windowKey)
      if (!captured.browserUrlHistory.length && !captured.workspaceDocHistory.length) {
        return
      }
      if (!entry.undone) {
        capture(entry, captured)
        forgetCapturedImports(windowKey, entry, captured)
        return
      }
      // A peer's pre-clear save can arrive on either side of its delayed capture.
      entry.receivedAt = Date.now()
      const restored = replayCapture(recent, entry, captured)
      if (!restored.browserUrlHistory.length && !restored.workspaceDocHistory.length) {
        return
      }
      edit = { restored }
    }
    if ('imported' in edit) {
      if (recent.length) {
        for (const [url, at] of edit.imported) {
          imported.set(url, { at, windowKey })
        }
        if (imported.size > MAX_BROWSER_HISTORY_ENTRIES) {
          const newest = [...imported].sort((a, b) => b[1].at - a[1].at)
          imported = new Map(newest.slice(0, MAX_BROWSER_HISTORY_ENTRIES))
        }
      }
      return
    }
    const saved = savedHistory()
    if ('removed' in edit) {
      const { removed: removal } = edit
      let awaiting: Set<string> | undefined
      if ('since' in removal) {
        awaiting = new Set(readers)
        awaiting.delete(windowKey)
        for (const [url, { at }] of imported) {
          if (at >= removal.since && at <= removal.at) {
            imported.delete(url)
          }
        }
      } else if ('normalizedUrl' in removal) {
        imported.delete(removal.normalizedUrl)
      }
      const dropped = filterBrowserHistory(saved, (row) => removalCovers(removal, row))
      const replayFrom = firstReplayRemoval()
      recent = recent.filter((entry, index) => {
        if (entry.undone) {
          const next = recent[index + 1]
          return active(entry) || !next || isRecent(next)
        }
        // Replacing Undo releases the rows, but a stalled reader can still save its old copy.
        if ('since' in removal && 'since' in entry.removal && entry.windowKey === windowKey) {
          entry.dropped = undefined
        }
        if (active(entry)) {
          return true
        }
        // A delayed capture must still pass through every deletion after its Undo.
        entry.dropped = undefined
        return index >= replayFrom
      })
      const urls = byPage(dropped.browserUrlHistory)
      const removedUrls = [...urls.keys()]
      recent.push({
        removal,
        windowKey,
        receivedAt: Date.now(),
        receivedTick: performance.now(),
        awaiting,
        dropped: { urls, docs: byPage(dropped.workspaceDocHistory) }
      })
      publish(
        windowKey,
        filterBrowserHistory(saved, (row) => !removalCovers(removal, row)),
        'since' in removal ? { removed: removal, removedUrls } : { removed: removal }
      )
      return
    }
    const { removalId } = edit.restored
    const undone = recent.find((entry) => entry.dropped && entry.removal.id === removalId)
    if (undone) {
      recent = recent.filter((entry) => entry !== undone)
      if ('since' in undone.removal) {
        recent.push({ ...undone, receivedAt: Date.now(), undone: true, dropped: undefined })
      }
    }
    // Rows that only another window listed went with the removal, so they come back with it.
    const parts: BrowserHistoryRows[] = [edit.restored]
    if (undone?.dropped) {
      parts.push({
        browserUrlHistory: [...undone.dropped.urls.values()],
        workspaceDocHistory: [...undone.dropped.docs.values()]
      })
    }
    const restored = joinHistory(parts)
    const next =
      saved.browserUrlHistory.length || saved.workspaceDocHistory.length
        ? joinHistory([restored, saved])
        : restored
    publish(windowKey, next, {
      restored: { ...restored, removalId }
    })
  })

  return {
    readSender,
    /** A save without the rows that another window removed while this one was on its way. */
    withoutRemoved: <T extends WorkspaceSessionPatch>(
      patch: T,
      windowKey: string | null,
      checkpoint = false
    ): T => {
      if (!patch?.browserUrlHistory && !patch?.workspaceDocHistory) {
        return patch
      }
      const replayFrom = firstReplayRemoval()
      const others = recent.filter(
        (entry, index) =>
          !entry.undone && entry.windowKey !== windowKey && (index >= replayFrom || active(entry))
      )
      if (others.length === 0) {
        return patch
      }
      const { browserUrlHistory: urls, workspaceDocHistory: docs } = patch
      const keepVisits = createVisitFilter(others, imported, checkpoint ? windowKey : null)
      return {
        ...patch,
        ...(urls && {
          browserUrlHistory: keepVisits(urls, () => savedHistory().browserUrlHistory)
        }),
        ...(docs && {
          workspaceDocHistory: keepVisits(docs, () => savedHistory().workspaceDocHistory)
        })
      }
    }
  }
}
