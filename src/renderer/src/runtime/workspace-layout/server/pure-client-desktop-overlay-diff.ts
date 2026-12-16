// Per-tab diffing for incremental desktop-only overlay patches on pure-client paired servers (M1, S3).

import type { AppState } from '@/store/types'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  pureClientDraftTabKey,
  type PureClientDesktopBrowserTabMeta,
  type PureClientDesktopOverlayPatch
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { buildPersistedBrowserPagesByWorkspace } from '@/lib/workspace/persistence/workspace-session-browser-tabs'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import { areDesktopPages } from './desktop-own-browser-tab'

/** A stand-in page built from the server's tab shell that still shows what it was built with. */
function isUnchangedShellFallback(page: BrowserPage): boolean {
  return page.shellFallbackUrl !== undefined && page.url === page.shellFallbackUrl
}

export type TrackedDraft = { readonly draft: string; readonly entry: PersistedOpenFile }
export type TrackedPages = {
  readonly pagesRef: readonly BrowserPage[]
  readonly handlesRef: AppState['remoteBrowserPageHandlesByPageId']
  readonly annotationsRef: AppState['browserAnnotationsByPageId']
}

function sameDraftMeta(a: PersistedOpenFile, b: PersistedOpenFile): boolean {
  return (
    a.filePath === b.filePath &&
    a.relativePath === b.relativePath &&
    a.worktreeId === b.worktreeId &&
    a.language === b.language &&
    a.isPreview === b.isPreview &&
    a.lastKnownDiskSignature === b.lastKnownDiskSignature
  )
}

function sameTabMeta(
  a: PureClientDesktopBrowserTabMeta | undefined,
  b: PureClientDesktopBrowserTabMeta
): boolean {
  return (
    a !== undefined &&
    a.sessionProfileId === b.sessionProfileId &&
    a.sessionPartition === b.sessionPartition
  )
}

export function diffDraftOverlayEntries(
  state: AppState,
  environmentId: string,
  sentDrafts: Map<string, TrackedDraft>,
  isInitialSync: boolean
): Pick<PureClientDesktopOverlayPatch, 'draftsSet' | 'draftsRemove'> {
  const draftsSet: Record<string, PersistedOpenFile> = {}
  const draftsRemove: string[] = []
  const activeDirtyKeys = new Set<string>()
  const cleanKeysOnInit: string[] = []
  for (const file of state.openFiles) {
    if (
      file.mode !== 'edit' ||
      file.runtimeEnvironmentId !== environmentId ||
      file.readOnly === true
    ) {
      continue
    }
    const tabKey = pureClientDraftTabKey(file.worktreeId, file.filePath)
    const draft = file.isDirty ? state.editorDrafts[file.id] : undefined
    if (draft === undefined) {
      if (isInitialSync) {
        cleanKeysOnInit.push(tabKey)
      }
      continue
    }
    activeDirtyKeys.add(tabKey)
    const prev = sentDrafts.get(tabKey)
    const entry: PersistedOpenFile = {
      filePath: file.filePath,
      relativePath: file.relativePath,
      worktreeId: file.worktreeId,
      language: file.language,
      ...(file.isPreview ? { isPreview: true } : {}),
      runtimeEnvironmentId: environmentId,
      dirtyDraftContent: draft,
      ...(file.lastKnownDiskSignature
        ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
        : {})
    }
    if (prev && prev.draft === draft && sameDraftMeta(prev.entry, entry)) {
      continue
    }
    sentDrafts.set(tabKey, { draft, entry })
    draftsSet[tabKey] = entry
  }
  for (const tabKey of sentDrafts.keys()) {
    if (!activeDirtyKeys.has(tabKey)) {
      sentDrafts.delete(tabKey)
      draftsRemove.push(tabKey)
    }
  }
  for (const tabKey of cleanKeysOnInit) {
    if (!activeDirtyKeys.has(tabKey) && !draftsRemove.includes(tabKey)) {
      draftsRemove.push(tabKey)
    }
  }
  return {
    ...(Object.keys(draftsSet).length > 0 ? { draftsSet } : {}),
    ...(draftsRemove.length > 0 ? { draftsRemove } : {})
  }
}

export function diffBrowserOverlayEntries(
  state: AppState,
  environmentId: string,
  sentPages: Map<string, TrackedPages>,
  sentMeta: Map<string, PureClientDesktopBrowserTabMeta>
): Pick<
  PureClientDesktopOverlayPatch,
  | 'browserPagesSet'
  | 'browserPagesRemove'
  | 'browserPagesKeepSaved'
  | 'browserTabMetaSet'
  | 'browserTabMetaRemove'
> {
  const browserPagesSet: Record<string, readonly BrowserPage[]> = {}
  const browserPagesRemove: string[] = []
  const browserPagesKeepSaved: Record<string, string[]> = {}
  const browserTabMetaSet: Record<string, PureClientDesktopBrowserTabMeta> = {}
  const browserTabMetaRemove: string[] = []
  const activePageWorktreeById = new Map<string, string>()
  const heldWorkspaceIds = new Set<string>()
  // A held tab's profile is still saved: the user may switch it before the page shows anything.
  const metaWorktreeById = new Map<string, string>()
  const keepSaved: Record<string, string[]> = {}
  const rawChanged: Record<string, BrowserPage[]> = {}
  for (const [wsId, pages] of Object.entries(state.browserPagesByWorkspace)) {
    if (!pages || pages.length === 0 || !areDesktopPages(state, pages)) {
      continue
    }
    const worktreeId = pages[0]?.worktreeId
    if (
      !worktreeId ||
      mirroredRuntimeEnvironmentIdForWorkspace(state, worktreeId) !== environmentId
    ) {
      continue
    }
    // Saving the stand-in would replace a page the overlay may still hold for this tab; removing
    // the tab's entry would lose it the same way. A tab drawn with nothing else is held whole
    // until the page shows something. Otherwise (other pages, or this window saved the tab before
    // they closed) the tab is sent and main keeps only the stand-ins' saved pages.
    const standInIds = pages.filter(isUnchangedShellFallback).map((page) => page.id)
    if (standInIds.length === pages.length && !sentPages.has(wsId)) {
      heldWorkspaceIds.add(wsId)
      metaWorktreeById.set(wsId, worktreeId)
      continue
    }
    if (standInIds.length > 0) {
      keepSaved[wsId] = standInIds
    }
    activePageWorktreeById.set(wsId, worktreeId)
    metaWorktreeById.set(wsId, worktreeId)
    const prev = sentPages.get(wsId)
    if (
      prev &&
      prev.pagesRef === pages &&
      prev.handlesRef === state.remoteBrowserPageHandlesByPageId &&
      prev.annotationsRef === state.browserAnnotationsByPageId
    ) {
      continue
    }
    rawChanged[wsId] = pages
    sentPages.set(wsId, {
      pagesRef: pages,
      handlesRef: state.remoteBrowserPageHandlesByPageId,
      annotationsRef: state.browserAnnotationsByPageId
    })
  }
  if (Object.keys(rawChanged).length > 0) {
    const persisted = buildPersistedBrowserPagesByWorkspace(
      rawChanged,
      state.remoteBrowserPageHandlesByPageId,
      state.browserAnnotationsByPageId
    )
    for (const [wsId, pages] of Object.entries(persisted ?? {})) {
      if (pages.length > 0) {
        browserPagesSet[wsId] = pages
        if (keepSaved[wsId]) {
          browserPagesKeepSaved[wsId] = keepSaved[wsId]
        }
      }
    }
  }
  for (const wsId of sentPages.keys()) {
    if (!activePageWorktreeById.has(wsId) && !heldWorkspaceIds.has(wsId)) {
      sentPages.delete(wsId)
      browserPagesRemove.push(wsId)
    }
  }
  const activeMetaIds = new Set<string>()
  for (const worktreeId of new Set(metaWorktreeById.values())) {
    for (const tab of state.browserTabsByWorktree?.[worktreeId] ?? []) {
      if (!metaWorktreeById.has(tab.id)) {
        continue
      }
      if (tab.sessionProfileId === undefined && tab.sessionPartition === undefined) {
        continue
      }
      const meta: PureClientDesktopBrowserTabMeta = {
        ...(tab.sessionProfileId !== undefined ? { sessionProfileId: tab.sessionProfileId } : {}),
        ...(tab.sessionPartition !== undefined ? { sessionPartition: tab.sessionPartition } : {})
      }
      activeMetaIds.add(tab.id)
      if (!sameTabMeta(sentMeta.get(tab.id), meta)) {
        sentMeta.set(tab.id, meta)
        browserTabMetaSet[tab.id] = meta
      }
    }
  }
  for (const wsId of sentMeta.keys()) {
    if (!activeMetaIds.has(wsId) && !heldWorkspaceIds.has(wsId)) {
      sentMeta.delete(wsId)
      browserTabMetaRemove.push(wsId)
    }
  }
  return {
    ...(Object.keys(browserPagesSet).length > 0 ? { browserPagesSet } : {}),
    ...(browserPagesRemove.length > 0 ? { browserPagesRemove } : {}),
    ...(Object.keys(browserPagesKeepSaved).length > 0 ? { browserPagesKeepSaved } : {}),
    ...(Object.keys(browserTabMetaSet).length > 0 ? { browserTabMetaSet } : {}),
    ...(browserTabMetaRemove.length > 0 ? { browserTabMetaRemove } : {})
  }
}
