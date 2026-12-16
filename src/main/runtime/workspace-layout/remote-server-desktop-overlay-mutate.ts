// Migration, per-window patch application, and read merging for RemoteServerDesktopOverlayStore.

import type { BrowserPage } from '../../../shared/browser/workspaces/browser-workspace-types'
import {
  pureClientDraftTabKey,
  type PureClientDesktopBrowserTabMeta,
  type PureClientDesktopOverlay,
  type PureClientDesktopOverlayPatch
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  emptyOverlayBucket,
  isOverlayBucketEmpty,
  MIGRATED_WINDOW_KEY,
  sameOverlayDraft,
  sameOverlayMeta,
  sameOverlayPages,
  type PersistedServerOverlay,
  type WindowOverlayBucket
} from './remote-server-desktop-overlay-parse'

export function migrateStoredSessionIntoOverlay(
  environmentId: string,
  entry: PersistedServerOverlay,
  storedSession: WorkspaceSessionState | null | undefined
): void {
  entry.draftsInitialized = true
  const migrated = entry.byWindow[MIGRATED_WINDOW_KEY] ?? emptyOverlayBucket()
  const ownedDrafts = new Set<string>()
  const ownedPages = new Set<string>()
  for (const [winKey, bucket] of Object.entries(entry.byWindow)) {
    if (winKey === MIGRATED_WINDOW_KEY) {
      continue
    }
    for (const key of Object.keys(bucket.drafts)) {
      ownedDrafts.add(key)
    }
    for (const key of Object.keys(bucket.browserPages)) {
      ownedPages.add(key)
    }
  }
  for (const [wsKey, files] of Object.entries(storedSession?.openFilesByWorktree ?? {})) {
    for (const file of files) {
      if (file.dirtyDraftContent === undefined) {
        continue
      }
      const tabKey = pureClientDraftTabKey(wsKey, file.filePath)
      if (!ownedDrafts.has(tabKey)) {
        migrated.drafts[tabKey] = {
          ...file,
          worktreeId: wsKey,
          runtimeEnvironmentId: environmentId
        }
      }
    }
  }
  const storedMetaById = new Map<string, PureClientDesktopBrowserTabMeta>()
  for (const tabs of Object.values(storedSession?.browserTabsByWorktree ?? {})) {
    for (const tab of tabs) {
      if (tab.sessionProfileId !== undefined || tab.sessionPartition !== undefined) {
        storedMetaById.set(tab.id, {
          ...(tab.sessionProfileId !== undefined ? { sessionProfileId: tab.sessionProfileId } : {}),
          ...(tab.sessionPartition !== undefined ? { sessionPartition: tab.sessionPartition } : {})
        })
      }
    }
  }
  for (const [wsId, pages] of Object.entries(storedSession?.browserPagesByWorkspace ?? {})) {
    if (
      !ownedPages.has(wsId) &&
      pages.length > 0 &&
      pages.every((page) => page.browserRuntimeEnvironmentId === null)
    ) {
      migrated.browserPages[wsId] = pages.map((page) => ({
        ...page,
        browserRuntimeEnvironmentId: null
      }))
      const meta = storedMetaById.get(wsId)
      if (meta) {
        migrated.browserTabMeta[wsId] = meta
      }
    }
  }
  if (!isOverlayBucketEmpty(migrated)) {
    entry.byWindow[MIGRATED_WINDOW_KEY] = migrated
  }
}

/** A stand-in the renderer drew from the server's shell keeps the page saved under its id (this
 *  window's first, then any window's) and is dropped when none is saved; it is never saved itself. */
function withSavedStandIns(
  entry: PersistedServerOverlay,
  windowKey: string,
  wsId: string,
  pages: readonly BrowserPage[],
  keepSaved: PureClientDesktopOverlayPatch['browserPagesKeepSaved']
): readonly BrowserPage[] {
  const standInIds = new Set(keepSaved?.[wsId] ?? [])
  if (standInIds.size === 0) {
    return pages
  }
  const buckets = [entry.byWindow[windowKey], ...Object.values(entry.byWindow)]
  const savedPage = (id: string): BrowserPage | undefined => {
    for (const bucket of buckets) {
      const page = bucket?.browserPages[wsId]?.find((saved) => saved.id === id)
      if (page) {
        return page
      }
    }
    return undefined
  }
  return pages.flatMap((page) => {
    if (!standInIds.has(page.id)) {
      return [page]
    }
    const saved = savedPage(page.id)
    return saved ? [saved] : []
  })
}

function removeOverlayPages(bucket: WindowOverlayBucket, wsId: string): boolean {
  if (!(wsId in bucket.browserPages)) {
    return false
  }
  delete bucket.browserPages[wsId]
  return true
}

export function applyOverlayPatchToEntry(
  entry: PersistedServerOverlay,
  windowKey: string,
  patch: PureClientDesktopOverlayPatch,
  isWindowLive?: (key: string) => boolean
): boolean {
  let changed = false
  const bucket = entry.byWindow[windowKey] ?? emptyOverlayBucket()
  const clearStale = (kind: keyof WindowOverlayBucket, key: string): void => {
    for (const [otherKey, otherBucket] of Object.entries(entry.byWindow)) {
      if (
        otherKey === windowKey ||
        (otherKey !== MIGRATED_WINDOW_KEY && isWindowLive?.(otherKey))
      ) {
        continue
      }
      if (key in otherBucket[kind]) {
        delete otherBucket[kind][key]
        changed = true
        if (isOverlayBucketEmpty(otherBucket)) {
          delete entry.byWindow[otherKey]
        }
      }
    }
  }
  for (const [tabKey, file] of Object.entries(patch.draftsSet ?? {})) {
    if (file.dirtyDraftContent !== undefined) {
      if (!sameOverlayDraft(bucket.drafts[tabKey], file)) {
        bucket.drafts[tabKey] = file
        changed = true
      }
      clearStale('drafts', tabKey)
    }
  }
  for (const tabKey of patch.draftsRemove ?? []) {
    if (tabKey in bucket.drafts) {
      delete bucket.drafts[tabKey]
      changed = true
    }
    clearStale('drafts', tabKey)
  }
  for (const [wsId, sentPages] of Object.entries(patch.browserPagesSet ?? {})) {
    const pages = withSavedStandIns(entry, windowKey, wsId, sentPages, patch.browserPagesKeepSaved)
    if (pages.length > 0) {
      if (!sameOverlayPages(bucket.browserPages[wsId], pages)) {
        bucket.browserPages[wsId] = pages
        changed = true
      }
      clearStale('browserPages', wsId)
    } else if (sentPages.length > 0) {
      // Only stand-ins with nothing saved under their ids are left: the closed pages go.
      changed = removeOverlayPages(bucket, wsId) || changed
      clearStale('browserPages', wsId)
    }
  }
  for (const wsId of patch.browserPagesRemove ?? []) {
    changed = removeOverlayPages(bucket, wsId) || changed
    clearStale('browserPages', wsId)
  }
  for (const [wsId, meta] of Object.entries(patch.browserTabMetaSet ?? {})) {
    if (!sameOverlayMeta(bucket.browserTabMeta[wsId], meta)) {
      bucket.browserTabMeta[wsId] = meta
      changed = true
    }
    clearStale('browserTabMeta', wsId)
  }
  for (const wsId of patch.browserTabMetaRemove ?? []) {
    if (wsId in bucket.browserTabMeta) {
      delete bucket.browserTabMeta[wsId]
      changed = true
    }
    clearStale('browserTabMeta', wsId)
  }
  if (isOverlayBucketEmpty(bucket)) {
    delete entry.byWindow[windowKey]
  } else {
    entry.byWindow[windowKey] = bucket
  }
  return changed
}

export function removeWorkspacesFromOverlayEntry(
  entry: PersistedServerOverlay,
  removedWorktreeIds: readonly string[]
): boolean {
  if (removedWorktreeIds.length === 0) {
    return false
  }
  const removed = new Set(removedWorktreeIds)
  let changed = false
  for (const [winKey, bucket] of Object.entries(entry.byWindow)) {
    for (const [tabKey, file] of Object.entries(bucket.drafts)) {
      if (removed.has(file.worktreeId)) {
        delete bucket.drafts[tabKey]
        changed = true
      }
    }
    for (const [wsId, pages] of Object.entries(bucket.browserPages)) {
      const worktreeId = pages[0]?.worktreeId
      if (worktreeId && removed.has(worktreeId)) {
        delete bucket.browserPages[wsId]
        delete bucket.browserTabMeta[wsId]
        changed = true
      }
    }
    if (isOverlayBucketEmpty(bucket)) {
      delete entry.byWindow[winKey]
    }
  }
  return changed
}

export function mergeOverlayEntry(entry: PersistedServerOverlay): PureClientDesktopOverlay | null {
  const browserPagesByWorkspace: Record<string, readonly BrowserPage[]> = {}
  const browserTabMetaByWorkspace: Record<string, PureClientDesktopBrowserTabMeta> = {}
  const draftsByKey = new Map<string, PersistedOpenFile>()
  const keys = Object.keys(entry.byWindow).sort((a, b) =>
    a === MIGRATED_WINDOW_KEY ? -1 : b === MIGRATED_WINDOW_KEY ? 1 : a.localeCompare(b)
  )
  for (const winKey of keys) {
    const bucket = entry.byWindow[winKey]!
    Object.assign(browserPagesByWorkspace, bucket.browserPages)
    Object.assign(browserTabMetaByWorkspace, bucket.browserTabMeta)
    for (const [tabKey, file] of Object.entries(bucket.drafts)) {
      draftsByKey.set(tabKey, file)
    }
  }
  const openFilesWithDrafts: Record<string, PersistedOpenFile[]> = {}
  for (const file of draftsByKey.values()) {
    ;(openFilesWithDrafts[file.worktreeId] ??= []).push(file)
  }
  const hasPages = Object.keys(browserPagesByWorkspace).length > 0
  const hasMeta = Object.keys(browserTabMetaByWorkspace).length > 0
  const hasDrafts = Object.keys(openFilesWithDrafts).length > 0
  if (!hasPages && !hasMeta && !hasDrafts) {
    return null
  }
  return {
    ...(hasPages ? { browserPagesByWorkspace } : {}),
    ...(hasMeta ? { browserTabMetaByWorkspace } : {}),
    ...(hasDrafts ? { openFilesWithDrafts } : {})
  }
}
