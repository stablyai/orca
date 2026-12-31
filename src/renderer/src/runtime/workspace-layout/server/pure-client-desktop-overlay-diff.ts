// Per-tab diffing for incremental desktop-only overlay patches on pure-client paired servers.

import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import {
  pureClientDraftTabKey,
  type PureClientBrowserAnnotations,
  type PureClientDesktopBrowserTabMeta,
  type PureClientDesktopOverlayPatch,
  type PureClientDraft,
  type PureClientTabSelection
} from '#shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { withStrandedEditorDrafts } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { buildPersistedBrowserPagesByWorkspace } from '@/lib/workspace/persistence/workspace-session-browser-tabs'
import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import {
  drawsServerWorkspaceFrames,
  frameDrawnServerWorkspaceIds
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import { heldDraftEntries, unsavedTextOfTab, type DraftState } from './held-draft-entries'
import { areDesktopPages } from './desktop-own-browser-tab'

export type TrackedDraft = {
  readonly draft: string
  readonly entry: PureClientDraft
  /** An open tab holds the text, not only the stranded ones. */
  readonly inTab: boolean
}
export type TrackedPages = {
  readonly pagesRef: readonly BrowserPage[]
  readonly handlesRef: AppState['remoteBrowserPageHandlesByPageId']
  readonly annotationsRef: AppState['browserAnnotationsByPageId']
}
export type TrackedAnnotations = {
  /** Null marks a failed patch so the next flush resends or removes while retaining worktreeId. */
  readonly ref: readonly BrowserPageAnnotation[] | null
  readonly worktreeId: string
}

function sameDraftMeta(a: PureClientDraft, b: PureClientDraft): boolean {
  return (
    a.waiting === b.waiting &&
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

export const hasServerWorkspaceInWindow = (
  g: Readonly<Record<string, unknown>> | undefined,
  env: string,
  k: string
) =>
  frameDrawnServerWorkspaceIds(env) ? drawsServerWorkspaceFrames(g, env, k) : g?.[k] !== undefined

/** Workspaces with sent content that left this window whole, not to another window; closing its last tab leaves the workspace. */
export function goneWorkspaces(
  state: Pick<AppState, 'groupsByWorktree'>,
  environmentId: string,
  sentDrafts: ReadonlyMap<string, TrackedDraft>,
  sentPages: ReadonlyMap<string, TrackedPages>,
  sentAnnotations?: ReadonlyMap<string, TrackedAnnotations>
): string[] {
  const sent = new Set([
    ...[...sentDrafts.values()].flatMap(({ entry, inTab }) => (inTab ? [entry.worktreeId] : [])),
    ...[...sentPages.values()].flatMap(({ pagesRef }) => pagesRef[0]?.worktreeId ?? []),
    ...[...(sentAnnotations?.values() ?? [])].flatMap(({ worktreeId }) =>
      worktreeId ? [worktreeId] : []
    )
  ])
  const hostId = toRuntimeExecutionHostId(environmentId)
  return [...sent].filter(
    (key) =>
      !hasServerWorkspaceInWindow(state.groupsByWorktree, environmentId, key) &&
      isWorkspaceOwnedByThisWindow(key, hostId)
  )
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
    const draftsSet: Record<string, PureClientDraft> = {}
    const draftsRemove: string[] = []
    const draftsRecovered: Record<string, string[]> = {}
    for (const file of recovered) {
      if (file.runtimeEnvironmentId !== environmentId) {
        continue
      }
      const key = pureClientDraftTabKey(file.worktreeId, file.filePath)
      if (file.dirtyDraftContent !== undefined) {
        ;(draftsRecovered[key] ??= []).push(file.dirtyDraftContent)
      }
      const held = drafts.get(key)
      if (held) {
        draftsSet[key] = held
      } else {
        draftsRemove.push(key)
      }
    }
    patches.set(environmentId, {
      draftsSet,
      draftsRemove,
      draftsEnded: draftsRemove,
      draftsRecovered
    })
  }
  return patches
}

type DM = ReadonlyMap<string, PureClientDraft>
type FD = readonly [readonly OpenFile[], DM, ((k: string) => boolean)?]

function fastDraftDiff(
  s: DraftState,
  env: string,
  sent: Map<string, TrackedDraft>,
  st: Set<string>,
  [ch, retry, uniq]: FD
) {
  const out: [string, string, PureClientDraft][] = []
  for (const f of ch) {
    const d = f.runtimeEnvironmentId === env ? unsavedTextOfTab(s, f) : undefined
    const [wt, k] = [f.worktreeId, pureClientDraftTabKey(f.worktreeId, f.filePath)]
    const p = sent.get(k)
    const base = p?.inTab ? p.entry : retry.get(k)
    if (d === undefined || !base || (uniq && !uniq(k))) {
      return null
    }
    const { strandedDrafts: _s, waiting: _w, startedHere: _h, ...rest } = base
    const r: PersistedOpenFile = { ...rest, dirtyDraftContent: d }
    const sd = s.strandedEditorDrafts[wt]
    const str = sd?.filter((x) => x.runtimeEnvironmentId === env && x.filePath === f.filePath)
    const f0 = str?.length ? withStrandedEditorDrafts({ [wt]: [r] }, { [wt]: str })[wt]![0]! : r
    const e: PureClientDraft = { ...f0, worktreeId: wt }
    const dr = e.dirtyDraftContent ?? ''
    void ((!p || p.draft !== dr || !sameDraftMeta(p.entry, e)) && out.push([k, dr, e]))
  }
  const draftsSet: Record<string, PureClientDraft> = {}
  for (const [k, d, e] of out) {
    sent.set(k, { draft: d, entry: e, inTab: true })
    draftsSet[k] = st.has(k) ? { ...e, startedHere: true } : e
  }
  return out.length ? { draftsSet } : {}
}

export function diffDraftOverlayEntries(
  state: DraftState,
  environmentId: string,
  sentDrafts: Map<string, TrackedDraft>,
  forgetsCleanFile: (tabKey: string) => boolean,
  ended: ReadonlySet<string>,
  started: Set<string>,
  fast?: FD
): Pick<PureClientDesktopOverlayPatch, 'draftsSet' | 'draftsRemove' | 'draftsEnded'> {
  const fp = fast?.[0].length ? fastDraftDiff(state, environmentId, sentDrafts, started, fast) : 0
  if (fp) {
    return fp
  }
  const draftsSet: Record<string, PureClientDraft> = {}
  const draftsRemove: string[] = []
  const { drafts, cleanKeys, tabKeys } = heldDraftEntries(state, environmentId)
  for (const [tabKey, entry] of drafts) {
    const draft = entry.dirtyDraftContent ?? ''
    const prev = sentDrafts.get(tabKey)
    if (prev && prev.draft === draft && sameDraftMeta(prev.entry, entry)) {
      continue
    }
    const inTab = tabKeys.has(tabKey)
    sentDrafts.set(tabKey, { draft, entry, inTab })
    // The tab left with its text; those still to be recovered here are no newer copy of it.
    const tabLeft = prev?.inTab === true && !inTab && !ended.has(tabKey)
    if (tabLeft) {
      draftsRemove.push(tabKey)
    }
    draftsSet[tabKey] = started.has(tabKey) || tabLeft ? { ...entry, startedHere: true } : entry
  }
  for (const tabKey of sentDrafts.keys()) {
    if (!drafts.has(tabKey)) {
      sentDrafts.delete(tabKey)
      draftsRemove.push(tabKey)
    }
  }
  // One that ended before it was sent may still be the text main handed this window, unless it started here.
  for (const tabKey of [...ended, ...cleanKeys.filter(forgetsCleanFile)]) {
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

function collectNonDesktopAnnotations(options: {
  readonly state: AppState
  readonly pages: readonly BrowserPage[]
  readonly worktreeId: string
  readonly sentAnnotations: Map<string, TrackedAnnotations>
  readonly activeAnnotationPageIds: Set<string>
  readonly browserAnnotationsSet: Record<string, PureClientBrowserAnnotations>
  readonly cleanInitialPageWorktrees: Map<string, string>
  readonly isInitialSync: boolean
}): void {
  const {
    state,
    pages,
    worktreeId,
    sentAnnotations,
    activeAnnotationPageIds,
    browserAnnotationsSet,
    cleanInitialPageWorktrees,
    isInitialSync
  } = options
  for (const page of pages) {
    const notes = state.browserAnnotationsByPageId[page.id]
    if (!notes || notes.length === 0) {
      if (isInitialSync) {
        cleanInitialPageWorktrees.set(page.id, worktreeId)
      }
      continue
    }
    activeAnnotationPageIds.add(page.id)
    const prev = sentAnnotations.get(page.id)
    if (prev && prev.ref === notes && prev.worktreeId === worktreeId) {
      continue
    }
    sentAnnotations.set(page.id, { ref: notes, worktreeId })
    browserAnnotationsSet[page.id] = { worktreeId, annotations: notes }
  }
}

export function diffBrowserOverlayEntries(
  state: AppState,
  environmentId: string,
  sentPages: Map<string, TrackedPages>,
  sentMeta: Map<string, PureClientDesktopBrowserTabMeta>,
  sentAnnotations = new Map<string, TrackedAnnotations>(),
  options?: {
    readonly isInitialSync?: boolean
    readonly removedAnnotationWorktrees?: Map<string, string>
  }
): Pick<
  PureClientDesktopOverlayPatch,
  | 'browserPagesSet'
  | 'browserPagesRemove'
  | 'browserTabMetaSet'
  | 'browserTabMetaRemove'
  | 'browserAnnotationsSet'
  | 'browserAnnotationsRemove'
> {
  const browserPagesSet: Record<string, readonly BrowserPage[]> = {}
  const browserPagesRemove: string[] = []
  const browserTabMetaSet: Record<string, PureClientDesktopBrowserTabMeta> = {}
  const browserTabMetaRemove: string[] = []
  const browserAnnotationsSet: Record<string, PureClientBrowserAnnotations> = {}
  const activePageWorktreeById = new Map<string, string>()
  const activeAnnotationPageIds = new Set<string>()
  const cleanInitialPageWorktrees = new Map<string, string>()
  const isInitialSync = options?.isInitialSync === true
  const rawChanged: Record<string, BrowserPage[]> = {}
  for (const [wsId, pages] of Object.entries(state.browserPagesByWorkspace)) {
    if (!pages || pages.length === 0) {
      continue
    }
    const worktreeId = pages[0]?.worktreeId
    if (
      !worktreeId ||
      mirroredRuntimeEnvironmentIdForWorkspace(state, worktreeId) !== environmentId
    ) {
      continue
    }
    if (!areDesktopPages(state, pages)) {
      collectNonDesktopAnnotations({
        state,
        pages,
        worktreeId,
        sentAnnotations,
        activeAnnotationPageIds,
        browserAnnotationsSet,
        cleanInitialPageWorktrees,
        isInitialSync
      })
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
  const browserAnnotationsRemove = collectRemovedAnnotationPageIds(
    sentAnnotations,
    activeAnnotationPageIds,
    cleanInitialPageWorktrees,
    options?.removedAnnotationWorktrees
  )
  return {
    ...(Object.keys(browserPagesSet).length > 0 ? { browserPagesSet } : {}),
    ...(browserPagesRemove.length > 0 ? { browserPagesRemove } : {}),
    ...(Object.keys(browserTabMetaSet).length > 0 ? { browserTabMetaSet } : {}),
    ...(browserTabMetaRemove.length > 0 ? { browserTabMetaRemove } : {}),
    ...(Object.keys(browserAnnotationsSet).length > 0 ? { browserAnnotationsSet } : {}),
    ...(browserAnnotationsRemove.length > 0 ? { browserAnnotationsRemove } : {})
  }
}

function collectRemovedAnnotationPageIds(
  sentAnnotations: Map<string, TrackedAnnotations>,
  activeAnnotationPageIds: ReadonlySet<string>,
  cleanInitialPageWorktrees: ReadonlyMap<string, string>,
  removedAnnotationWorktrees?: Map<string, string>
): string[] {
  const removed = new Set<string>()
  for (const [pageId, tracked] of sentAnnotations) {
    if (!activeAnnotationPageIds.has(pageId)) {
      sentAnnotations.delete(pageId)
      removed.add(pageId)
      removedAnnotationWorktrees?.set(pageId, tracked.worktreeId)
    }
  }
  for (const [pageId, worktreeId] of cleanInitialPageWorktrees) {
    if (!activeAnnotationPageIds.has(pageId)) {
      removed.add(pageId)
      if (!removedAnnotationWorktrees?.has(pageId)) {
        removedAnnotationWorktrees?.set(pageId, worktreeId)
      }
    }
  }
  return [...removed]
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
