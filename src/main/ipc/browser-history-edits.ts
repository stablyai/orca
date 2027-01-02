import {
  filterBrowserHistory,
  removalCovers,
  removalCoversTimestamp,
  removalMatchesScope,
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
const MAX_DROPPED_KEYS = (MAX_BROWSER_HISTORY_ENTRIES + MAX_WORKSPACE_DOC_HISTORY_ENTRIES) * 4
type RecentRemoval = {
  removal: BrowserHistoryRemoval
  windowKey: string
  receivedAt: number
  receivedTick: number
  awaiting?: Set<string>
  acknowledged?: Set<string>
  undone?: boolean
  droppedKeys?: Set<string>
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

function droppedRowKey(row: BrowserHistoryRow, key = pageKey(row)): string {
  return `${row.lastVisitedAt}:${key}`
}

function rememberDrop(entry: RecentRemoval, row: BrowserHistoryRow, key = pageKey(row)): void {
  const dropKey = droppedRowKey(row, key)
  entry.droppedKeys ??= new Set()
  entry.droppedKeys.delete(dropKey)
  entry.droppedKeys.add(dropKey)
  if (entry.droppedKeys.size > MAX_DROPPED_KEYS) {
    const [oldest] = entry.droppedKeys
    entry.droppedKeys.delete(oldest)
  }
}

function matchesDropped(entry: RecentRemoval, row: BrowserHistoryRow, key = pageKey(row)): boolean {
  const pages = 'normalizedUrl' in row ? entry.dropped?.urls : entry.dropped?.docs
  return (
    entry.droppedKeys?.has(droppedRowKey(row, key)) === true ||
    pages?.get(key)?.lastVisitedAt === row.lastVisitedAt
  )
}

function capture(
  entry: RecentRemoval,
  rows: BrowserHistoryRows,
  matches: (row: BrowserHistoryRow) => boolean
): void {
  const merge = <R extends BrowserHistoryRow>(
    pages: Map<string, R> | undefined,
    pending: R[],
    limit: number
  ): Map<string, R> | undefined => {
    for (const row of pending) {
      const key = pageKey(row)
      if (!matches(row)) {
        continue
      }
      rememberDrop(entry, row, key)
      if (pages) {
        const previous = pages.get(key)
        if (!previous || row.lastVisitedAt > previous.lastVisitedAt) {
          pages.set(key, row)
        }
      }
    }
    if (!pages) {
      return undefined
    }
    return pages.size <= limit
      ? pages
      : byPage(
          [...pages.values()].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt).slice(0, limit)
        )
  }
  const { dropped } = entry
  const urls = merge(dropped?.urls, rows.browserUrlHistory, MAX_BROWSER_HISTORY_ENTRIES)
  const docs = merge(dropped?.docs, rows.workspaceDocHistory, MAX_WORKSPACE_DOC_HISTORY_ENTRIES)
  if (dropped && urls && docs) {
    dropped.urls = urls
    dropped.docs = docs
  }
}

// A busy peer may report after Undo. Later removals take their share and can be undone in turn.
function replayCapture(
  recent: RecentRemoval[],
  entry: RecentRemoval,
  captured: RemovedBrowserHistory,
  now = Date.now()
): RemovedBrowserHistory {
  let restored = filterBrowserHistory(
    captured,
    (row) => matchesDropped(entry, row) || removalCovers(entry.removal, row, now)
  )
  for (const next of recent.slice(recent.indexOf(entry) + 1)) {
    if (!restored.browserUrlHistory.length && !restored.workspaceDocHistory.length) {
      break
    }
    if (!next.undone) {
      capture(next, restored, (row) => removalCovers(next.removal, row, now))
      restored = filterBrowserHistory(
        restored,
        (row) => !matchesDropped(next, row) && !removalCovers(next.removal, row, now)
      )
    }
  }
  return restored
}

type ImportedVisits = Map<string, number>

function createVisitFilter(
  others: RecentRemoval[],
  windowKey: string | null,
  imported: ImportedVisits | undefined,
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
      const removes = (entry: RecentRemoval): boolean => {
        // Exact match in dropped stays removed even if the clock catches up past a future timestamp.
        if (matchesDropped(entry, row)) {
          return true
        }
        // Once this window has applied the removal, any non-dropped row it saves is post-removal.
        if (windowKey && entry.acknowledged?.has(windowKey)) {
          return false
        }
        const { removal, receivedAt, receivedTick } = entry
        if (!removalCovers(removal, row, now)) {
          return false
        }
        const old =
          now >= receivedAt
            ? row.lastVisitedAt <= receivedAt
            : now - row.lastVisitedAt > Math.ceil(tick - receivedTick)
        return row.lastVisitedAt > now || old
      }
      const covering = others.find(removes)
      if (
        !covering ||
        ('normalizedUrl' in row && imported?.get(row.normalizedUrl) === row.lastVisitedAt)
      ) {
        kept.push(row)
        continue
      }
      rememberDrop(covering, row)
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
    pending?.forEach((rows, entry) =>
      capture(entry, rows, (row) => removalCovers(entry.removal, row, now))
    )
    return kept
  }
}

function historyReaders(resolveSender: SessionSenderResolver, removals: () => RecentRemoval[]) {
  const readers = new Set<string>()
  const imports = new Map<string, ImportedVisits>()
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
        imports.delete(key)
        for (const entry of removals()) {
          entry.awaiting?.delete(key)
          entry.acknowledged?.delete(key)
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
  return { readers, readSender, imports }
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
  const { readers, readSender, imports } = historyReaders(resolveSender, () => recent)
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

  ipc.handle('session:edit-browser-history', (event, request: BrowserHistoryRequest) => {
    const windowKey = readSender(event)?.windowKey
    if (!windowKey || isFenced()) {
      return
    }
    let edit = request
    if ('captured' in edit) {
      const { captured } = edit
      const entry = recent.find(({ removal }) => removal.id === captured.removalId)
      if (!entry || entry.windowKey === windowKey) {
        return
      }
      entry.awaiting?.delete(windowKey)
      entry.acknowledged ??= new Set()
      entry.acknowledged.add(windowKey)
      if (!captured.browserUrlHistory.length && !captured.workspaceDocHistory.length) {
        return
      }
      if (!entry.undone) {
        // Trust peer-reported captures within scope even if main's clock caught up in flight.
        capture(entry, captured, (row) => removalMatchesScope(entry.removal, row))
        return
      }
      if (!('since' in entry.removal)) {
        return
      }
      // A peer's pre-clear save can arrive on either side of its delayed capture.
      const now = Date.now()
      entry.receivedAt = now
      const restored = replayCapture(recent, entry, captured, now)
      if (!restored.browserUrlHistory.length && !restored.workspaceDocHistory.length) {
        return
      }
      edit = { restored }
    }
    if ('imported' in edit) {
      if (recent.length) {
        const now = Date.now()
        const visits = imports.get(windowKey) ?? new Map<string, number>()
        // Until this window applies a Clear, its old imports still belong to that Clear.
        const pending = recent.flatMap(({ removal, awaiting, undone }) =>
          !undone && awaiting?.has(windowKey) && 'since' in removal ? [removal] : []
        )
        for (const [url, at] of edit.imported) {
          if (!pending.some((range) => removalCoversTimestamp(range, at, now))) {
            visits.set(url, at)
          }
        }
        imports.set(
          windowKey,
          visits.size > MAX_BROWSER_HISTORY_ENTRIES
            ? new Map([...visits].sort((a, b) => b[1] - a[1]).slice(0, MAX_BROWSER_HISTORY_ENTRIES))
            : visits
        )
      }
      return
    }
    const saved = savedHistory()
    if ('removed' in edit) {
      const now = Date.now()
      const { removed: removal } = edit
      let awaiting: Set<string> | undefined
      if ('since' in removal) {
        awaiting = new Set(readers)
        awaiting.delete(windowKey)
        for (const visits of imports.values()) {
          for (const [url, at] of visits) {
            if (removalCoversTimestamp(removal, at, now)) {
              visits.delete(url)
            }
          }
        }
      } else if ('normalizedUrl' in removal) {
        for (const visits of imports.values()) {
          visits.delete(removal.normalizedUrl)
        }
      }
      const dropped = filterBrowserHistory(saved, (row) => removalCovers(removal, row, now))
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
      const entry: RecentRemoval = {
        removal,
        windowKey,
        receivedAt: now,
        receivedTick: performance.now(),
        awaiting,
        dropped: { urls, docs: byPage(dropped.workspaceDocHistory) }
      }
      for (const row of dropped.browserUrlHistory) {
        rememberDrop(entry, row, row.normalizedUrl)
      }
      for (const row of dropped.workspaceDocHistory) {
        rememberDrop(entry, row)
      }
      recent.push(entry)
      publish(
        windowKey,
        filterBrowserHistory(saved, (row) => !removalCovers(removal, row, now)),
        'since' in removal ? { removed: removal, removedUrls } : { removed: removal }
      )
      return
    }
    const { removalId } = edit.restored
    const undone = recent.find((entry) => entry.dropped && entry.removal.id === removalId)
    if (undone) {
      recent = recent.filter((entry) => entry !== undone)
      if ('since' in undone.removal) {
        recent.push({
          ...undone,
          receivedAt: Date.now(),
          undone: true,
          acknowledged: undefined,
          dropped: undefined,
          droppedKeys: undefined
        })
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
    /** Marks a full local session read as already reflecting current removals. */
    noteLocalHydrated: (windowKey: string): void => {
      for (const entry of recent) {
        if (!entry.undone && entry.windowKey !== windowKey) {
          entry.awaiting?.delete(windowKey)
          entry.acknowledged ??= new Set()
          entry.acknowledged.add(windowKey)
        }
      }
    },
    /** Merges the saved history into every window's own list. */
    shareSaved: (): void => {
      const restored = { ...savedHistory(), removalId: '' }
      broadcastToFullWindowsOrFallback(null, 'session:browser-history-edited', { restored })
    },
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
      const keepVisits = createVisitFilter(
        others,
        windowKey,
        windowKey ? imports.get(windowKey) : undefined,
        checkpoint ? windowKey : null
      )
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
