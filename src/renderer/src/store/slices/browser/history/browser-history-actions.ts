import {
  filterBrowserHistory,
  removalCovers,
  type BrowserHistoryRemoval,
  type BrowserHistoryRemovalScope,
  type BrowserHistoryRow,
  type BrowserHistoryRows,
  type RemovedBrowserHistory
} from '#shared/workspace-session/browser-history-edit'
import { redactBrowserMetadata } from '../../../../../../shared/browser/browser-metadata-redaction'
import type { BrowserHistoryEntry } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserSlice } from '../browser-slice-contract'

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
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../../shared/browser/browser-blank-page'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createBrowserHistoryActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  BrowserSlice,
  | 'recordWorkspaceDocVisit'
  | 'addBrowserHistoryEntry'
  | 'mergeBrowserHistoryEntries'
  | 'removeBrowserHistoryEntry'
  | 'restoreBrowserHistory'
  | 'applyBrowserHistoryEdit'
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
  const takeOut = (removal: BrowserHistoryRemoval): BrowserHistoryRows => {
    const { browserUrlHistory, workspaceDocHistory } = get()
    const history = { browserUrlHistory, workspaceDocHistory }
    const removed = filterBrowserHistory(history, (row) => removalCovers(removal, row))
    removed.browserUrlHistory.forEach((entry) => markRemoved(entry.normalizedUrl))
    if (removed.browserUrlHistory.length > 0 || removed.workspaceDocHistory.length > 0) {
      set(filterBrowserHistory(history, (row) => !removalCovers(removal, row)))
    }
    return removed
  }
  const remove = (scope: BrowserHistoryRemovalScope): RemovedBrowserHistory => {
    const removal = { ...scope, id: createNonSecureContextUuid(), at: Date.now() }
    void window.api.session?.editBrowserHistory?.({ removed: removal })
    // This window drops every match, also one dated ahead because the clock was set back.
    return { ...takeOut({ ...removal, at: Infinity }), removalId: removal.id }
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
          (!faviconUrl || existing.faviconUrl === safeMetadata.faviconUrl)
        ) {
          return s
        }
        const now = Date.now()
        let next: BrowserHistoryEntry[]
        if (existing) {
          const updated: BrowserHistoryEntry = {
            ...existing,
            title: safeMetadata.title,
            // No icon yet is not "no icon": a report before the icon arrives keeps the saved one.
            ...(faviconUrl ? { faviconUrl: safeMetadata.faviconUrl } : {}),
            ...(bump ? { lastVisitedAt: now, visitCount: existing.visitCount + 1 } : {})
          }
          // Move bumped visits to index 0 so the list stays recency-ordered without re-sorting.
          next = bump
            ? [updated, ...s.browserUrlHistory.filter((entry) => entry !== existing)]
            : s.browserUrlHistory.map((entry) => (entry === existing ? updated : entry))
        } else {
          next = [
            {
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
        return { count: 0, includesUpdates: false }
      }
      let imported: BrowserHistoryEntry[] = []
      let includesUpdates = false
      const now = Date.now()
      set((s) => {
        const byKey = new Map<string, BrowserHistoryEntry>()
        for (const existing of s.browserUrlHistory) {
          byKey.set(existing.normalizedUrl, existing)
        }
        const changes = new Map<string, 'added' | 'updated'>()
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
            if (
              nextLastVisitedAt !== current.lastVisitedAt ||
              nextVisitCount !== current.visitCount ||
              nextTitle !== current.title ||
              nextFavicon !== current.faviconUrl
            ) {
              byKey.set(normalizedUrl, {
                ...current,
                title: nextTitle,
                ...(nextFavicon !== undefined ? { faviconUrl: nextFavicon } : {}),
                lastVisitedAt: nextLastVisitedAt,
                visitCount: nextVisitCount
              })
              if (!changes.has(normalizedUrl)) {
                changes.set(normalizedUrl, 'updated')
              }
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
            changes.set(normalizedUrl, 'added')
          }
        }
        if (changes.size === 0) {
          return s
        }
        const normalized = normalizeBrowserHistoryEntries([...byKey.values()])
        imported = normalized.filter((entry) => changes.has(entry.normalizedUrl))
        includesUpdates = imported.some((entry) => changes.get(entry.normalizedUrl) === 'updated')
        return { browserUrlHistory: normalized }
      })
      if (imported.length) {
        // Imported visits retain their old dates even when imported after a peer's clear.
        void window.api.session?.editBrowserHistory?.({
          imported: imported.map(({ normalizedUrl, lastVisitedAt }) => [
            normalizedUrl,
            lastVisitedAt
          ])
        })
      }
      return { count: imported.length, includesUpdates }
    },

    removeBrowserHistoryEntry: (normalizedUrl) => remove({ normalizedUrl }),

    applyBrowserHistoryEdit: (edit) => {
      if ('removed' in edit) {
        // Another window may have visited and removed a page this window never listed.
        if ('normalizedUrl' in edit.removed) {
          markRemoved(edit.removed.normalizedUrl)
        }
        edit.removedUrls?.forEach(markRemoved)
        const removed = takeOut(edit.removed)
        // Even an empty capture tells main this window has applied the clear.
        if ('since' in edit.removed) {
          void window.api.session?.editBrowserHistory?.({
            captured: { ...removed, removalId: edit.removed.id }
          })
        }
      } else {
        get().restoreBrowserHistory(edit.restored, { share: false })
      }
    },

    restoreBrowserHistory: (removed, options) => {
      if (options?.share ?? true) {
        void window.api.session?.editBrowserHistory?.({ restored: removed })
      }
      for (const entry of removed.browserUrlHistory) {
        removedUrls.delete(entry.normalizedUrl)
      }
      set((s) => {
        // A peer can restore a newer visit after our local Undo. Keep revisits across clock rollback.
        const now = Date.now()
        const canRestore = (row: BrowserHistoryRow, live?: BrowserHistoryRow): boolean =>
          !live || (row.lastVisitedAt > live.lastVisitedAt && row.lastVisitedAt <= now)
        const liveUrls = new Map(s.browserUrlHistory.map((live) => [live.normalizedUrl, live]))
        const urls = removed.browserUrlHistory.filter((entry) =>
          canRestore(entry, liveUrls.get(entry.normalizedUrl))
        )
        const docs = removed.workspaceDocHistory.filter((entry) =>
          canRestore(
            entry,
            s.workspaceDocHistory.find((live) =>
              browserPageDocLocationsEqual(live.docLocation, entry.docLocation)
            )
          )
        )
        if (urls.length === 0 && docs.length === 0) {
          return s
        }
        return {
          browserUrlHistory: urls.length
            ? normalizeBrowserHistoryEntries([...urls, ...s.browserUrlHistory])
            : s.browserUrlHistory,
          workspaceDocHistory: docs.length
            ? normalizeWorkspaceDocHistoryEntries([...docs, ...s.workspaceDocHistory])
            : s.workspaceDocHistory
        }
      })
    },

    removeWorkspaceDocHistoryEntry: (docLocation) => {
      remove({ docLocation })
    },

    // One clear for both sources: the dropdown presents them as one history.
    clearBrowserHistory: (since = 0) => remove({ since }),

    setBrowserHistoryPageId: (pageId) => set({ browserHistoryPageId: pageId })
  }
}
