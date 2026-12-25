// Migration, per-window patch application, and read merging for RemoteServerDesktopOverlayStore.

import type { BrowserPage } from '../../../shared/browser/workspaces/browser-workspace-types'
import {
  pureClientDraftTabKey,
  type PureClientDesktopBrowserTabMeta,
  type PureClientDesktopOverlay,
  type PureClientDesktopOverlayPatch
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import {
  foldRepeatedEditorFiles,
  unsavedDraftFiles
} from '../../../shared/workspace-session/repeated-editor-files'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  emptyOverlayBucket,
  isOverlayBucketEmpty,
  isStagedDraftsKey,
  MIGRATED_WINDOW_KEY,
  orderedWindowKeys,
  sameOverlayDraft,
  sameOverlayMeta,
  sameOverlayPages,
  type PersistedServerOverlay,
  type WindowOverlayBucket
} from './remote-server-desktop-overlay-parse'
import { markTypedApart, noteTextTakenOver, readableDraft } from './remote-server-draft-origins'
import { isMovedDraftsKey, mergeMovedDrafts } from './remote-server-moved-drafts'

export function migrateStoredSessionIntoOverlay(
  environmentId: string,
  entry: PersistedServerOverlay,
  storedSession: WorkspaceSessionState | null | undefined
): void {
  entry.draftsInitialized = true
  const migrated = entry.byWindow[MIGRATED_WINDOW_KEY] ?? emptyOverlayBucket()
  const ownedDrafts = new Set<string>()
  const ownedPages = new Set<string>()
  for (const bucket of Object.values(entry.byWindow)) {
    for (const key of Object.keys(bucket.drafts)) {
      ownedDrafts.add(key)
    }
    for (const key of Object.keys(bucket.browserPages)) {
      ownedPages.add(key)
    }
  }
  for (const [wsKey, files] of Object.entries(storedSession?.openFilesByWorktree ?? {})) {
    const texts = unsavedDraftFiles(files).map((file) => ({
      ...file,
      worktreeId: wsKey,
      runtimeEnvironmentId: environmentId
    }))
    for (const file of foldRepeatedEditorFiles(texts)) {
      const tabKey = pureClientDraftTabKey(wsKey, file.filePath)
      if (!ownedDrafts.has(tabKey)) {
        migrated.drafts[tabKey] = file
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

/** Whether a tab showing the removed entry is still open outside the window that removes it. */
export type OverlayHeldOutsideWindow = {
  readonly browserTab?: (browserTabId: string) => boolean
  readonly draft?: (draftTabKey: string) => boolean
}

/** The tab went on in another window, so its text was neither saved nor discarded. */
export const isDraftHandedOver = (
  patch: PureClientDesktopOverlayPatch,
  tabKey: string,
  heldOutside?: OverlayHeldOutsideWindow
): boolean => !patch.draftsEnded?.includes(tabKey) && heldOutside?.draft?.(tabKey) === true

export function applyOverlayPatchToEntry(
  entry: PersistedServerOverlay,
  windowKey: string,
  patch: PureClientDesktopOverlayPatch,
  isWindowLive?: (key: string) => boolean,
  heldOutside?: OverlayHeldOutsideWindow,
  /** The window reloads after a move and has not read the moved edits yet. */
  keepMovedDrafts = false
): boolean {
  let changed = false
  const bucket = entry.byWindow[windowKey] ?? emptyOverlayBucket()
  const clearStale = (kind: keyof WindowOverlayBucket, key: string): void => {
    for (const [otherKey, otherBucket] of Object.entries(entry.byWindow)) {
      if (
        otherKey === windowKey ||
        (otherKey !== MIGRATED_WINDOW_KEY && isWindowLive?.(otherKey)) ||
        isStagedDraftsKey(otherKey) ||
        (keepMovedDrafts && isMovedDraftsKey(otherKey))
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
  const handOffToMigrated = <K extends keyof WindowOverlayBucket>(kind: K, wsId: string): void => {
    const value = bucket[kind][wsId]
    if (value === undefined) {
      return
    }
    if (kind === 'drafts' && bucket.drafts[wsId]?.startedHere) {
      markTypedApart(entry.byWindow, wsId, (key) => key !== windowKey && !!isWindowLive?.(key))
    }
    const ownedElsewhere = Object.entries(entry.byWindow).some(
      ([otherKey, otherBucket]) =>
        otherKey !== windowKey &&
        otherKey !== MIGRATED_WINDOW_KEY &&
        // An older text still waiting to be recovered is no newer copy.
        !isStagedDraftsKey(otherKey) &&
        !isMovedDraftsKey(otherKey) &&
        wsId in otherBucket[kind] &&
        // Typed there without this text, so it is no newer copy of it.
        !(kind === 'drafts' && otherBucket.drafts[wsId]?.startedHere)
    )
    if (!ownedElsewhere) {
      const migrated = entry.byWindow[MIGRATED_WINDOW_KEY] ?? emptyOverlayBucket()
      const stored = migrated.drafts[wsId]
      migrated[kind][wsId] = value
      if (kind === 'drafts') {
        migrated.drafts[wsId] = readableDraft(bucket.drafts[wsId]!, stored)
      }
      entry.byWindow[MIGRATED_WINDOW_KEY] = migrated
    }
    delete bucket[kind][wsId]
    changed = true
  }
  for (const [tabKey, sent] of Object.entries(patch.draftsSet ?? {})) {
    if (sent.dirtyDraftContent !== undefined) {
      const file = bucket.drafts[tabKey]?.startedHere
        ? { ...sent, startedHere: true as const }
        : sent
      if (!sameOverlayDraft(bucket.drafts[tabKey], file)) {
        bucket.drafts[tabKey] = file
        changed = true
      }
      // Main's stored text is no older copy of one this window typed without having it.
      if (!file.startedHere) {
        noteTextTakenOver(entry.byWindow, tabKey, file)
        clearStale('drafts', tabKey)
      }
    }
  }
  for (const tabKey of patch.draftsRemove ?? []) {
    if (isDraftHandedOver(patch, tabKey, heldOutside)) {
      handOffToMigrated('drafts', tabKey)
      continue
    }
    const own = bucket.drafts[tabKey]
    if (own) {
      delete bucket.drafts[tabKey]
      changed = true
    }
    if (!own?.startedHere) {
      clearStale('drafts', tabKey)
    }
  }
  for (const [wsId, pages] of Object.entries(patch.browserPagesSet ?? {})) {
    if (pages.length > 0) {
      if (!sameOverlayPages(bucket.browserPages[wsId], pages)) {
        bucket.browserPages[wsId] = pages
        changed = true
      }
      clearStale('browserPages', wsId)
    }
  }
  for (const wsId of patch.browserPagesRemove ?? []) {
    if (heldOutside?.browserTab?.(wsId)) {
      handOffToMigrated('browserPages', wsId)
      continue
    }
    if (wsId in bucket.browserPages) {
      delete bucket.browserPages[wsId]
      changed = true
    }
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
    if (heldOutside?.browserTab?.(wsId)) {
      handOffToMigrated('browserTabMeta', wsId)
      continue
    }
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
    // An empty staged bucket still waits for text first typed while a move commits.
    if (isOverlayBucketEmpty(bucket) && !isStagedDraftsKey(winKey)) {
      delete entry.byWindow[winKey]
    }
  }
  return changed
}

export function mergeOverlayEntry(
  entry: PersistedServerOverlay | undefined,
  tabSelection: PureClientDesktopOverlay['tabSelectionByWorktree'] = {},
  saved?: WorkspaceSessionState
): PureClientDesktopOverlay | null {
  const browserPagesByWorkspace: Record<string, readonly BrowserPage[]> = {}
  const browserTabMetaByWorkspace: Record<string, PureClientDesktopBrowserTabMeta> = {}
  const draftsByKey = new Map<string, PersistedOpenFile>()
  const byWindow = entry?.byWindow ?? {}
  for (const winKey of orderedWindowKeys(byWindow)) {
    const bucket = byWindow[winKey]!
    Object.assign(browserPagesByWorkspace, bucket.browserPages)
    Object.assign(browserTabMetaByWorkspace, bucket.browserTabMeta)
    for (const [tabKey, file] of Object.entries(bucket.drafts)) {
      draftsByKey.set(tabKey, readableDraft(file, byWindow[MIGRATED_WINDOW_KEY]?.drafts[tabKey]))
    }
  }
  if (entry) {
    mergeMovedDrafts(entry, draftsByKey, saved)
  }
  const openFilesWithDrafts: Record<string, PersistedOpenFile[]> = {}
  for (const file of draftsByKey.values()) {
    ;(openFilesWithDrafts[file.worktreeId] ??= []).push(file)
  }
  const hasPages = Object.keys(browserPagesByWorkspace).length > 0
  const hasMeta = Object.keys(browserTabMetaByWorkspace).length > 0
  const hasDrafts = Object.keys(openFilesWithDrafts).length > 0
  const hasSelection = Object.keys(tabSelection).length > 0
  if (!hasPages && !hasMeta && !hasDrafts && !hasSelection) {
    return null
  }
  return {
    ...(hasPages ? { browserPagesByWorkspace } : {}),
    ...(hasMeta ? { browserTabMetaByWorkspace } : {}),
    ...(hasDrafts ? { openFilesWithDrafts } : {}),
    ...(hasSelection ? { tabSelectionByWorktree: { ...tabSelection } } : {})
  }
}
