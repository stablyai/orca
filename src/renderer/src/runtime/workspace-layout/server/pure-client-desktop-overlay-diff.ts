// Per-tab diffing for incremental desktop-only overlay patches on pure-client paired servers.

import type { AppState } from '@/store/types'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  pureClientDraftTabKey,
  type PureClientDesktopBrowserTabMeta,
  type PureClientDesktopOverlayPatch,
  type PureClientDraft,
  type PureClientTabSelection
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { isEditDroppedOnClose } from '@/components/editor/save/flush/edits-dropped-on-close'
import {
  withStrandedEditorDrafts,
  type StrandedEditorDrafts
} from '@/lib/workspace/persistence/stranded-editor-drafts'
import { buildPersistedBrowserPagesByWorkspace } from '@/lib/workspace/persistence/workspace-session-browser-tabs'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import { frameDrawnServerWorkspaceIds } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import { areDesktopPages } from './desktop-own-browser-tab'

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
    a.lastKnownDiskSignature === b.lastKnownDiskSignature &&
    structuralValuesEqual(a.strandedDrafts, b.strandedDrafts)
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

type DraftState = Pick<AppState, 'openFiles' | 'editorDrafts' | 'strandedEditorDrafts'>

/** The server's unsaved texts this window holds, one entry per file; stranded ones travel on it. */
function heldDraftEntries(
  state: DraftState,
  environmentId: string
): { drafts: Map<string, PersistedOpenFile>; cleanKeys: string[] } {
  const live: Record<string, PersistedOpenFile[]> = {}
  const cleanKeys: string[] = []
  for (const file of state.openFiles) {
    if (
      file.mode !== 'edit' ||
      file.runtimeEnvironmentId !== environmentId ||
      file.readOnly === true
    ) {
      continue
    }
    const draft =
      file.isDirty && !isEditDroppedOnClose(file.id) ? state.editorDrafts[file.id] : undefined
    if (draft === undefined) {
      cleanKeys.push(pureClientDraftTabKey(file.worktreeId, file.filePath))
      continue
    }
    ;(live[file.worktreeId] ??= []).push({
      filePath: file.filePath,
      relativePath: file.relativePath,
      worktreeId: file.worktreeId,
      language: file.language,
      ...(file.isPreview ? { isPreview: true } : {}),
      ...(file.fromProjectMove ? { fromProjectMove: true } : {}),
      runtimeEnvironmentId: environmentId,
      dirtyDraftContent: draft,
      ...(file.lastKnownDiskSignature
        ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
        : {})
    })
  }
  const stranded: StrandedEditorDrafts = {}
  for (const [ownerKey, files] of Object.entries(state.strandedEditorDrafts)) {
    const own = files.filter((file) => file.runtimeEnvironmentId === environmentId)
    if (own.length > 0) {
      stranded[ownerKey] = own
    }
  }
  const drafts = new Map<string, PersistedOpenFile>()
  for (const [worktreeId, files] of Object.entries(withStrandedEditorDrafts(live, stranded))) {
    for (const file of files) {
      drafts.set(pureClientDraftTabKey(worktreeId, file.filePath), { ...file, worktreeId })
    }
  }
  return { drafts, cleanKeys }
}

/** What main still has to forget of `recovered`, whose texts other tabs hold now. */
export function recoveredDraftPatches(
  state: DraftState,
  recovered: readonly PersistedOpenFile[]
): Map<string, PureClientDesktopOverlayPatch> {
  const patches = new Map<string, PureClientDesktopOverlayPatch>()
  const environmentIds = new Set(recovered.flatMap((file) => file.runtimeEnvironmentId ?? []))
  for (const environmentId of environmentIds) {
    const { drafts } = heldDraftEntries(state, environmentId)
    const draftsSet: Record<string, PersistedOpenFile> = {}
    const draftsRemove: string[] = []
    for (const file of recovered) {
      if (file.runtimeEnvironmentId !== environmentId) {
        continue
      }
      const key = pureClientDraftTabKey(file.worktreeId, file.filePath)
      const held = drafts.get(key)
      if (held) {
        draftsSet[key] = held
      } else {
        draftsRemove.push(key)
      }
    }
    patches.set(environmentId, { draftsSet, draftsRemove, draftsEnded: draftsRemove })
  }
  return patches
}

export function diffDraftOverlayEntries(
  state: DraftState,
  environmentId: string,
  sentDrafts: Map<string, TrackedDraft>,
  forgetsCleanFiles: boolean,
  ended: ReadonlySet<string>,
  started: Set<string>
): Pick<PureClientDesktopOverlayPatch, 'draftsSet' | 'draftsRemove' | 'draftsEnded'> {
  const draftsSet: Record<string, PureClientDraft> = {}
  const draftsRemove: string[] = []
  const { drafts, cleanKeys } = heldDraftEntries(state, environmentId)
  for (const [tabKey, entry] of drafts) {
    const draft = entry.dirtyDraftContent ?? ''
    const prev = sentDrafts.get(tabKey)
    if (prev && prev.draft === draft && sameDraftMeta(prev.entry, entry)) {
      continue
    }
    sentDrafts.set(tabKey, { draft, entry })
    draftsSet[tabKey] = started.has(tabKey) ? { ...entry, startedHere: true } : entry
  }
  for (const tabKey of sentDrafts.keys()) {
    if (!drafts.has(tabKey)) {
      sentDrafts.delete(tabKey)
      draftsRemove.push(tabKey)
    }
  }
  // One that ended before it was sent may still be the text main handed this window, unless it started here.
  for (const tabKey of [...ended, ...(forgetsCleanFiles ? cleanKeys : [])]) {
    if (!drafts.has(tabKey) && !started.has(tabKey) && !draftsRemove.includes(tabKey)) {
      draftsRemove.push(tabKey)
    }
  }
  for (const tabKey of started) {
    if (!drafts.has(tabKey)) {
      started.delete(tabKey)
    }
  }
  const draftsEnded = draftsRemove.filter((tabKey) => ended.has(tabKey))
  return {
    ...(Object.keys(draftsSet).length > 0 ? { draftsSet } : {}),
    ...(draftsRemove.length > 0 ? { draftsRemove } : {}),
    ...(draftsEnded.length > 0 ? { draftsEnded } : {})
  }
}

export function diffBrowserOverlayEntries(
  state: AppState,
  environmentId: string,
  sentPages: Map<string, TrackedPages>,
  sentMeta: Map<string, PureClientDesktopBrowserTabMeta>
): Pick<
  PureClientDesktopOverlayPatch,
  'browserPagesSet' | 'browserPagesRemove' | 'browserTabMetaSet' | 'browserTabMetaRemove'
> {
  const browserPagesSet: Record<string, readonly BrowserPage[]> = {}
  const browserPagesRemove: string[] = []
  const browserTabMetaSet: Record<string, PureClientDesktopBrowserTabMeta> = {}
  const browserTabMetaRemove: string[] = []
  const activePageWorktreeById = new Map<string, string>()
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
    activePageWorktreeById.set(wsId, worktreeId)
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
      }
    }
  }
  for (const wsId of sentPages.keys()) {
    if (!activePageWorktreeById.has(wsId)) {
      sentPages.delete(wsId)
      browserPagesRemove.push(wsId)
    }
  }
  const activeMetaIds = new Set<string>()
  for (const worktreeId of new Set(activePageWorktreeById.values())) {
    for (const tab of state.browserTabsByWorktree?.[worktreeId] ?? []) {
      if (!activePageWorktreeById.has(tab.id)) {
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
    if (!activeMetaIds.has(wsId)) {
      sentMeta.delete(wsId)
      browserTabMetaRemove.push(wsId)
    }
  }
  return {
    ...(Object.keys(browserPagesSet).length > 0 ? { browserPagesSet } : {}),
    ...(browserPagesRemove.length > 0 ? { browserPagesRemove } : {}),
    ...(Object.keys(browserTabMetaSet).length > 0 ? { browserTabMetaSet } : {}),
    ...(browserTabMetaRemove.length > 0 ? { browserTabMetaRemove } : {})
  }
}

/** Only workspaces this window draws: its copy of another window's workspace is stale. */
export function diffTabSelectionEntries(
  state: Pick<AppState, 'groupsByWorktree' | 'activeGroupIdByWorktree'>,
  environmentId: string,
  sentSelection: Map<string, PureClientTabSelection>
): Pick<PureClientDesktopOverlayPatch, 'tabSelectionSet'> {
  const drawn = frameDrawnServerWorkspaceIds(environmentId) ?? new Set<string>()
  const tabSelectionSet: Record<string, PureClientTabSelection> = {}
  for (const worktreeId of drawn) {
    const activeGroupId = state.activeGroupIdByWorktree?.[worktreeId]
    const groups: Record<string, { activeTabId: string; recentTabIds: readonly string[] }> = {}
    for (const group of state.groupsByWorktree?.[worktreeId] ?? []) {
      if (group.activeTabId) {
        groups[group.id] = {
          activeTabId: group.activeTabId,
          recentTabIds: group.recentTabIds ?? []
        }
      }
    }
    if (Object.keys(groups).length === 0) {
      continue
    }
    const selection = { ...(activeGroupId ? { activeGroupId } : {}), groups }
    if (!structuralValuesEqual(sentSelection.get(worktreeId), selection)) {
      sentSelection.set(worktreeId, selection)
      tabSelectionSet[worktreeId] = selection
    }
  }
  for (const worktreeId of sentSelection.keys()) {
    if (!drawn.has(worktreeId)) {
      sentSelection.delete(worktreeId)
    }
  }
  return Object.keys(tabSelectionSet).length > 0 ? { tabSelectionSet } : {}
}
