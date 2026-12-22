import { redactBrowserMetadata } from '../../../../../../shared/browser/browser-metadata-redaction'
import type { BrowserHistoryEntry } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type {
  BrowserSlice,
  BrowserSliceGet,
  BrowserSliceSet,
  RemovedBrowserHistory
} from '../browser-slice-contract'

import { redactKagiSessionToken } from '../../../../../../shared/browser/navigation/browser-url'
import {
  MAX_BROWSER_HISTORY_ENTRIES,
  normalizeBrowserHistoryEntries,
  normalizeBrowserHistoryUrl
} from '../../../../../../shared/workspace-session/workspace-session-browser-history'
import {
  type WorkspaceDocHistoryEntry,
  MAX_WORKSPACE_DOC_HISTORY_ENTRIES,
  normalizeWorkspaceDocHistoryEntries,
  normalizeWorkspaceDocHistoryTitle,
  workspaceDocHistoryEntriesEqual
} from '../../../../../../shared/workspace-session/workspace-doc-history'
import { browserPageDocLocationsEqual } from '../../../../../../shared/browser/workspaces/browser-page-doc-location'
import '../../../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../../shared/browser/browser-blank-page'
import { clearPartitionHistory, partitionAttribution } from './browser-history-partition'

export function createBrowserHistoryActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<
  BrowserSlice,
  | 'recordWorkspaceDocVisit'
  | 'addBrowserHistoryEntry'
  | 'mergeBrowserHistoryEntries'
  | 'removeBrowserHistoryEntry'
  | 'restoreBrowserHistory'
  | 'removeWorkspaceDocHistoryEntry'
  | 'clearBrowserHistory'
  | 'setBrowserHistoryPageId'
> {
  // Rows removed this session; a title or icon report for an open page must not re-create them.
  // Capped like history itself so repeated removals cannot grow it for the whole session.
  const removedUrls = new Set<string>()
  const markRemoved = (normalizedUrl: string): void => {
    removedUrls.delete(normalizedUrl)
    removedUrls.add(normalizedUrl)
    if (removedUrls.size > MAX_BROWSER_HISTORY_ENTRIES) {
      const [oldest] = removedUrls
      removedUrls.delete(oldest)
    }
  }
  return {
    recordWorkspaceDocVisit: (docLocation, title, options) => {
      const bump = options?.bump ?? true
      set((s) => {
        const now = Date.now()
        const existing = s.workspaceDocHistory.find((entry) =>
          browserPageDocLocationsEqual(entry.docLocation, docLocation)
        )
        if (!existing && !bump) {
          // A title refresh for a document never visited records nothing.
          return s
        }
        const normalizedTitle = normalizeWorkspaceDocHistoryTitle(
          title ?? existing?.title,
          docLocation
        )
        const updated: WorkspaceDocHistoryEntry | null = existing
          ? {
              ...existing,
              title: normalizedTitle,
              ...(bump ? { lastVisitedAt: now, visitCount: existing.visitCount + 1 } : {})
            }
          : null
        // Repeated preview title events return same state unless over-cap trimming still needs work.
        if (
          existing &&
          updated &&
          workspaceDocHistoryEntriesEqual(updated, existing) &&
          s.workspaceDocHistory.length <= MAX_WORKSPACE_DOC_HISTORY_ENTRIES
        ) {
          return s
        }
        const next: WorkspaceDocHistoryEntry[] = updated
          ? s.workspaceDocHistory.map((entry) => (entry === existing ? updated : entry))
          : [
              { docLocation, title: normalizedTitle, lastVisitedAt: now, visitCount: 1 },
              ...s.workspaceDocHistory
            ]
        return {
          workspaceDocHistory:
            next.length > MAX_WORKSPACE_DOC_HISTORY_ENTRIES
              ? normalizeWorkspaceDocHistoryEntries(next)
              : next
        }
      })
    },

    addBrowserHistoryEntry: (url, title, faviconUrl, options) => {
      const bump = options?.bump ?? true
      const partition = options?.partition
      const safeUrl = redactKagiSessionToken(url)
      const safeMetadata = redactBrowserMetadata({ title, faviconUrl })
      if (safeUrl === ORCA_BROWSER_BLANK_URL || safeUrl === 'about:blank' || !safeUrl) {
        return
      }
      const normalized = normalizeBrowserHistoryUrl(safeUrl)
      if (bump) {
        removedUrls.delete(normalized)
      }
      set((s) => {
        const existing = s.browserUrlHistory.find((entry) => entry.normalizedUrl === normalized)
        if (!existing && removedUrls.has(normalized)) {
          return s
        }
        // Repeated title or icon reports for an unchanged row must not wake history subscribers.
        if (
          existing &&
          !bump &&
          existing.title === safeMetadata.title &&
          (faviconUrl === undefined || existing.faviconUrl === safeMetadata.faviconUrl)
        ) {
          return s
        }
        const now = Date.now()
        let next: BrowserHistoryEntry[]
        if (existing) {
          const updated: BrowserHistoryEntry = {
            ...existing,
            // Why: a visit records which partition saw the page, so Clear browsing data can scope history.
            ...(bump ? partitionAttribution(existing, partition) : {}),
            title: safeMetadata.title,
            ...(faviconUrl !== undefined ? { faviconUrl: safeMetadata.faviconUrl } : {}),
            ...(bump ? { lastVisitedAt: now, visitCount: existing.visitCount + 1 } : {})
          }
          // Move bumped visits to index 0 so the list stays recency-ordered without re-sorting.
          next = bump
            ? [updated, ...s.browserUrlHistory.filter((entry) => entry !== existing)]
            : s.browserUrlHistory.map((entry) => (entry === existing ? updated : entry))
        } else {
          next = [
            {
              ...(partition ? { partitions: [partition] } : {}),
              url: safeUrl,
              normalizedUrl: normalized,
              title: safeMetadata.title,
              ...(faviconUrl !== undefined ? { faviconUrl: safeMetadata.faviconUrl } : {}),
              lastVisitedAt: now,
              visitCount: 1
            },
            ...s.browserUrlHistory
          ]
        }
        if (next.length > MAX_BROWSER_HISTORY_ENTRIES) {
          // Preserve recency order if the system clock stepped behind the previous head timestamp.
          next =
            now < (s.browserUrlHistory[0]?.lastVisitedAt ?? 0)
              ? normalizeBrowserHistoryEntries(next)
              : next.slice(0, MAX_BROWSER_HISTORY_ENTRIES)
        }
        return { browserUrlHistory: next }
      })
    },

    mergeBrowserHistoryEntries: (entries) => {
      if (entries.length === 0) {
        return 0
      }
      let retainedImportedCount = 0
      const now = Date.now()
      set((s) => {
        const byKey = new Map<string, BrowserHistoryEntry>()
        for (const existing of s.browserUrlHistory) {
          byKey.set(existing.normalizedUrl, existing)
        }
        const touchedKeys = new Set<string>()
        for (const raw of entries) {
          const safeUrl = redactKagiSessionToken(raw.url)
          if (!safeUrl || safeUrl === ORCA_BROWSER_BLANK_URL || safeUrl === 'about:blank') {
            continue
          }
          if (!Number.isFinite(raw.lastVisitedAt) || raw.lastVisitedAt <= 0) {
            continue
          }
          const clampedVisitedAt = Math.min(raw.lastVisitedAt, now)
          const safeVisitCount =
            Number.isFinite(raw.visitCount) && raw.visitCount > 0 ? Math.floor(raw.visitCount) : 1
          const safeMetadata = redactBrowserMetadata({
            title: raw.title,
            faviconUrl: raw.faviconUrl
          })
          const normalizedUrl = normalizeBrowserHistoryUrl(safeUrl)
          const current = byKey.get(normalizedUrl)
          if (current) {
            const nextLastVisitedAt = Math.max(current.lastVisitedAt, clampedVisitedAt)
            const nextVisitCount = Math.max(current.visitCount, safeVisitCount)
            const nextTitle = current.title.trim() ? current.title : safeMetadata.title
            const nextFavicon = current.faviconUrl ?? safeMetadata.faviconUrl
            const addUnscopedVisit = Boolean(current.partitions && !current.hasUnscopedVisits)
            if (
              addUnscopedVisit ||
              nextLastVisitedAt !== current.lastVisitedAt ||
              nextVisitCount !== current.visitCount ||
              nextTitle !== current.title ||
              nextFavicon !== current.faviconUrl
            ) {
              byKey.set(normalizedUrl, {
                ...current,
                ...(addUnscopedVisit ? partitionAttribution(current, undefined) : {}),
                title: nextTitle,
                ...(nextFavicon !== undefined ? { faviconUrl: nextFavicon } : {}),
                lastVisitedAt: nextLastVisitedAt,
                visitCount: nextVisitCount
              })
              touchedKeys.add(normalizedUrl)
            }
          } else {
            byKey.set(normalizedUrl, {
              url: safeUrl,
              normalizedUrl,
              title: safeMetadata.title,
              ...(safeMetadata.faviconUrl !== undefined
                ? { faviconUrl: safeMetadata.faviconUrl }
                : {}),
              lastVisitedAt: clampedVisitedAt,
              visitCount: safeVisitCount
            })
            touchedKeys.add(normalizedUrl)
          }
        }
        if (touchedKeys.size === 0) {
          return s
        }
        const normalized = normalizeBrowserHistoryEntries([...byKey.values()])
        retainedImportedCount = normalized.filter((entry) =>
          touchedKeys.has(entry.normalizedUrl)
        ).length
        return { browserUrlHistory: normalized }
      })
      return retainedImportedCount
    },

    removeBrowserHistoryEntry: (normalizedUrl) => {
      const removed =
        get().browserUrlHistory.find((entry) => entry.normalizedUrl === normalizedUrl) ?? null
      if (removed) {
        markRemoved(removed.normalizedUrl)
        set((s) => ({
          browserUrlHistory: s.browserUrlHistory.filter((entry) => entry !== removed)
        }))
      }
      return removed
    },

    restoreBrowserHistory: (removed) => {
      for (const entry of removed.browserUrlHistory) {
        removedUrls.delete(entry.normalizedUrl)
      }
      set((s) => {
        // A revisit between remove and Undo already re-created the row; keep the live one.
        const liveUrls = new Set(s.browserUrlHistory.map((live) => live.normalizedUrl))
        const urls = removed.browserUrlHistory.filter((entry) => !liveUrls.has(entry.normalizedUrl))
        const docs = removed.workspaceDocHistory.filter(
          (entry) =>
            !s.workspaceDocHistory.some((live) =>
              browserPageDocLocationsEqual(live.docLocation, entry.docLocation)
            )
        )
        if (urls.length === 0 && docs.length === 0) {
          return s
        }
        return {
          browserUrlHistory: normalizeBrowserHistoryEntries([...urls, ...s.browserUrlHistory]),
          workspaceDocHistory: [...docs, ...s.workspaceDocHistory]
        }
      })
    },

    removeWorkspaceDocHistoryEntry: (docLocation) => {
      set((s) => ({
        workspaceDocHistory: s.workspaceDocHistory.filter(
          (entry) => !browserPageDocLocationsEqual(entry.docLocation, docLocation)
        )
      }))
    },

    // One clear for both sources: the dropdown presents them as one history.
    clearBrowserHistory: (since = -Infinity, partition) => {
      if (partition) {
        const { kept, removed } = clearPartitionHistory(
          get().browserUrlHistory,
          since,
          partition,
          markRemoved
        )
        set({ browserUrlHistory: kept })
        return { browserUrlHistory: removed, workspaceDocHistory: [] }
      }
      const { browserUrlHistory, workspaceDocHistory } = get()
      const removed: RemovedBrowserHistory = {
        browserUrlHistory: browserUrlHistory.filter((entry) => entry.lastVisitedAt >= since),
        workspaceDocHistory: workspaceDocHistory.filter((entry) => entry.lastVisitedAt >= since)
      }
      for (const entry of removed.browserUrlHistory) {
        markRemoved(entry.normalizedUrl)
      }
      set({
        browserUrlHistory: browserUrlHistory.filter((entry) => entry.lastVisitedAt < since),
        workspaceDocHistory: workspaceDocHistory.filter((entry) => entry.lastVisitedAt < since)
      })
      return removed
    },

    setBrowserHistoryPageId: (pageId) => set({ browserHistoryPageId: pageId })
  }
}
