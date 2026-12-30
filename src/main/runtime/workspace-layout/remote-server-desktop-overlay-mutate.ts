// Migration, per-window patch application, and read merging for RemoteServerDesktopOverlayStore.

import type { BackendDesktopOverlayPatch } from '#shared/backend/backend-desktop-state-ipc-channels'
import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import {
  pureClientDraftTabKey,
  type PureClientDesktopBrowserTabMeta,
  type PureClientDesktopOverlay,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import {
  foldRepeatedEditorFiles,
  unsavedDraftFiles
} from '#shared/workspace-session/repeated-editor-files'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import {
  emptyOverlayBucket,
  isOverlayBucketEmpty,
  isStagedDraftsKey,
  MIGRATED_WINDOW_KEY,
  orderedWindowKeys,
  sameOverlayAnnotations,
  sameOverlayDraft,
  sameOverlayMeta,
  sameOverlayPages,
  type PersistedServerOverlay,
  type WindowOverlayBucket
} from './remote-server-desktop-overlay-parse'
import {
  draftToStore,
  markTypedApart,
  noteTextTakenOver,
  readableDraft
} from './remote-server-draft-origins'
import { isDraftHandedOver, type OverlayHeldOutsideWindow } from './remote-server-draft-hand-over'
import { asUnlistedText, notClosedCheck } from './remote-server-unlisted-workspaces'
import { isMovedDraftsKey, mergeMovedDrafts, textsOf } from './remote-server-moved-drafts'

export function migrateStoredSessionIntoOverlay(
  environmentId: string,
  entry: PersistedServerOverlay,
  storedSession: WorkspaceSessionState | null | undefined
): void {
  entry.draftsInitialized = true
  const migrated = entry.byWindow[MIGRATED_WINDOW_KEY] ?? emptyOverlayBucket()
  const ownedDrafts = new Set<string>()
  const ownedPages = new Set<string>()
  const ownedAnnotations = new Set<string>()
  const staged = Object.entries(entry.byWindow).flatMap(([key, { drafts }]) =>
    isStagedDraftsKey(key) ? [drafts] : []
  )
  for (const [bucketKey, bucket] of Object.entries(entry.byWindow)) {
    // A moved text is read beside the file's own one, and a move still under way may be undone.
    const isMove = isMovedDraftsKey(bucketKey) || isStagedDraftsKey(bucketKey)
    for (const key of isMove ? [] : Object.keys(bucket.drafts)) {
      ownedDrafts.add(key)
    }
    for (const key of Object.keys(bucket.browserPages)) {
      ownedPages.add(key)
    }
    for (const key of Object.keys(bucket.browserAnnotations)) {
      ownedAnnotations.add(key)
    }
  }
  for (const [wsKey, files] of Object.entries(storedSession?.openFilesByWorktree ?? {})) {
    const texts = unsavedDraftFiles(files)
      // A text equal to the staged one is the move's own copy, which its commit or undo settles.
      .filter(({ filePath, dirtyDraftContent }) => {
        const tabKey = pureClientDraftTabKey(wsKey, filePath)
        return !staged.some((drafts) => textsOf(drafts[tabKey]).includes(dirtyDraftContent))
      })
      .map((file) => ({ ...file, worktreeId: wsKey, runtimeEnvironmentId: environmentId }))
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
      continue
    }
    for (const page of pages) {
      if (
        !ownedAnnotations.has(page.id) &&
        page.browserRuntimeEnvironmentId !== null &&
        page.worktreeId &&
        page.annotations &&
        page.annotations.length > 0
      ) {
        migrated.browserAnnotations[page.id] = {
          worktreeId: page.worktreeId,
          annotations: page.annotations
        }
      }
    }
  }
  if (!isOverlayBucketEmpty(migrated)) {
    entry.byWindow[MIGRATED_WINDOW_KEY] = migrated
  }
}

/** A window's own texts, open or closed; one only stored, or waiting to be recovered, is no newer copy. */
export const isWindowBucketKey = (key: string): boolean =>
  key !== MIGRATED_WINDOW_KEY && !isStagedDraftsKey(key) && !isMovedDraftsKey(key)

export function applyOverlayPatchToEntry(
  entry: PersistedServerOverlay,
  windowKey: string,
  patch: BackendDesktopOverlayPatch,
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
    if (kind === 'drafts') {
      markTypedApart(
        entry.byWindow,
        windowKey,
        wsId,
        isWindowBucketKey,
        patch.draftsFolded?.includes(wsId)
      )
    }
    const ownedElsewhere = Object.entries(entry.byWindow).some(
      ([otherKey, otherBucket]) =>
        otherKey !== windowKey &&
        isWindowBucketKey(otherKey) &&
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
  const notClosed = notClosedCheck(bucket, patch.workspacesGone, heldOutside)
  // Removals first: a tab can leave with its text while others of the file stay to be recovered.
  for (const tabKey of patch.draftsRemove ?? []) {
    const own = bucket.drafts[tabKey]
    const keptUnlisted = notClosed.draft(own)
    if (isDraftHandedOver(patch, tabKey, keptUnlisted, heldOutside)) {
      if (own && keptUnlisted) {
        bucket.drafts[tabKey] = asUnlistedText(own)
      }
      handOffToMigrated('drafts', tabKey)
      continue
    }
    if (own) {
      delete bucket.drafts[tabKey]
      changed = true
    }
    if (!own?.startedHere) {
      clearStale('drafts', tabKey)
    }
  }
  for (const [tabKey, sent] of Object.entries(patch.draftsSet ?? {})) {
    if (sent.dirtyDraftContent !== undefined) {
      const stored = entry.byWindow[MIGRATED_WINDOW_KEY]?.drafts[tabKey]
      const file = draftToStore(entry.byWindow, windowKey, tabKey, sent, stored, isWindowLive)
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
    if (notClosed.browserTab(wsId)) {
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
    if (notClosed.browserTab(wsId)) {
      handOffToMigrated('browserTabMeta', wsId)
      continue
    }
    if (wsId in bucket.browserTabMeta) {
      delete bucket.browserTabMeta[wsId]
      changed = true
    }
    clearStale('browserTabMeta', wsId)
  }
  // One window owns a browser page at a time; sets and owned clears supersede any live sibling copy.
  const clearOtherAnnotationCopies = (pageId: string): void => {
    for (const [otherKey, otherBucket] of Object.entries(entry.byWindow)) {
      if (otherKey === windowKey || isStagedDraftsKey(otherKey)) {
        continue
      }
      if (pageId in otherBucket.browserAnnotations) {
        delete otherBucket.browserAnnotations[pageId]
        changed = true
        if (isOverlayBucketEmpty(otherBucket)) {
          delete entry.byWindow[otherKey]
        }
      }
    }
  }
  if (
    applyBrowserAnnotationOverlayPatch(
      bucket,
      patch,
      notClosed.browserAnnotation,
      handOffToMigrated,
      clearOtherAnnotationCopies
    )
  ) {
    changed = true
  }
  if (isOverlayBucketEmpty(bucket)) {
    delete entry.byWindow[windowKey]
  } else {
    entry.byWindow[windowKey] = bucket
  }
  return changed
}

function applyBrowserAnnotationOverlayPatch(
  bucket: WindowOverlayBucket,
  patch: PureClientDesktopOverlayPatch,
  isHeldElsewhere: (pageId: string) => boolean,
  handOffToMigrated: (kind: 'browserAnnotations', key: string) => void,
  clearOtherCopies: (pageId: string) => void
): boolean {
  let changed = false
  for (const [pageId, notes] of Object.entries(patch.browserAnnotationsSet ?? {})) {
    if (notes.worktreeId && notes.annotations.length > 0) {
      if (!sameOverlayAnnotations(bucket.browserAnnotations[pageId], notes)) {
        bucket.browserAnnotations[pageId] = notes
        changed = true
      }
      clearOtherCopies(pageId)
    }
  }
  for (const pageId of patch.browserAnnotationsRemove ?? []) {
    if (isHeldElsewhere(pageId)) {
      handOffToMigrated('browserAnnotations', pageId)
      continue
    }
    if (pageId in bucket.browserAnnotations) {
      delete bucket.browserAnnotations[pageId]
      changed = true
    }
    clearOtherCopies(pageId)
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
  const browserAnnotationsByPageId: Record<string, readonly BrowserPageAnnotation[]> = {}
  const draftsByKey = new Map<string, PersistedOpenFile>()
  const byWindow = entry?.byWindow ?? {}
  for (const winKey of orderedWindowKeys(byWindow)) {
    const bucket = byWindow[winKey]!
    Object.assign(browserPagesByWorkspace, bucket.browserPages)
    Object.assign(browserTabMetaByWorkspace, bucket.browserTabMeta)
    for (const [pageId, notes] of Object.entries(bucket.browserAnnotations)) {
      browserAnnotationsByPageId[pageId] = notes.annotations
    }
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
  const hasAnnotations = Object.keys(browserAnnotationsByPageId).length > 0
  const hasDrafts = Object.keys(openFilesWithDrafts).length > 0
  const hasSelection = Object.keys(tabSelection).length > 0
  if (!hasPages && !hasMeta && !hasAnnotations && !hasDrafts && !hasSelection) {
    return null
  }
  return {
    ...(hasPages ? { browserPagesByWorkspace } : {}),
    ...(hasMeta ? { browserTabMetaByWorkspace } : {}),
    ...(hasAnnotations ? { browserAnnotationsByPageId } : {}),
    ...(hasDrafts ? { openFilesWithDrafts } : {}),
    ...(hasSelection ? { tabSelectionByWorktree: { ...tabSelection } } : {})
  }
}
