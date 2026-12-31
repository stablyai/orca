// Incrementally push desktop-only view content (local webview pages, unsaved editor drafts, shown tabs) for a
// frozen pure-client paired server to main's separate desktop overlay store, debounced per tab.

import type { AppState } from '@/store/types'
import type {
  PureClientDesktopBrowserTabMeta,
  PureClientDesktopOverlayPatch,
  PureClientDraft,
  PureClientTabSelection
} from '#shared/workspace-session/pure-client-desktop-overlay'
import { shallow } from '@/store/shallow'
import { trackDraftChanges } from './ended-editor-drafts'
import { heldDraftEntries } from './held-draft-entries'
import { hadTextOf, noteTextsHadAtDisconnect } from './stored-texts-known-here'
import {
  diffBrowserOverlayEntries,
  diffDraftOverlayEntries,
  diffTabSelectionEntries,
  goneWorkspaces,
  hasServerWorkspaceInWindow,
  type TrackedAnnotations,
  type TrackedDraft,
  type TrackedPages
} from './pure-client-desktop-overlay-diff'

export const DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS = 500

const draftFields = (state: AppState) => ({
  openFiles: state.openFiles,
  editorDrafts: state.editorDrafts,
  strandedEditorDrafts: state.strandedEditorDrafts
})
const browserFields = (state: AppState) => ({
  browserPagesByWorkspace: state.browserPagesByWorkspace,
  remoteBrowserPageHandlesByPageId: state.remoteBrowserPageHandlesByPageId,
  browserAnnotationsByPageId: state.browserAnnotationsByPageId,
  browserTabsByWorktree: state.browserTabsByWorktree
})
const selectionFields = (state: AppState) => ({
  groupsByWorktree: state.groupsByWorktree,
  activeGroupIdByWorktree: state.activeGroupIdByWorktree
})
const overlayFields = (state: AppState) => ({
  ...draftFields(state),
  ...browserFields(state),
  ...selectionFields(state)
})

/** Texts of failed sends whose tab has left this window; outlives a sync the lost backend closed. */
export type UnsentLeftTexts = Map<string, { readonly file: PureClientDraft; readonly sent: number }>
let sends = 0

export type PureClientDesktopOverlaySyncOptions = {
  readonly leftTexts?: UnsentLeftTexts
  readonly afterBackendLoss?: boolean
  readonly debounceMs?: number
  readonly initialState?: AppState
  readonly initialDraftChanges?: {
    ended: ReadonlySet<string>
    started: ReadonlySet<string>
    removals?: ReadonlySet<string>
  }
  readonly readState?: () => AppState | null
  readonly readStateForUnload?: () => AppState | null
  readonly sendPatch?: (environmentId: string, patch: PureClientDesktopOverlayPatch) => unknown
}

const INVALIDATED_HANDLES: AppState['remoteBrowserPageHandlesByPageId'] = {}
const INVALIDATED_META: PureClientDesktopBrowserTabMeta = {
  sessionProfileId: '\0',
  sessionPartition: '\0'
}

const draftPresenceChanged = (a: AppState['editorDrafts'], b: AppState['editorDrafts']) =>
  Object.keys(a).some((id) => (a[id] !== undefined) !== (b[id] !== undefined)) ||
  Object.keys(b).some((id) => b[id] !== undefined && a[id] === undefined)

/** An edit saved or discarded within the delay: main must hear of it, or a moved text fills that file. */
function endsUnsentEdit(pending: AppState, state: AppState): boolean {
  if (state.openFiles === pending.openFiles) {
    return (
      state.editorDrafts !== pending.editorDrafts &&
      Object.keys(pending.editorDrafts).some(
        (id) => pending.editorDrafts[id] !== undefined && state.editorDrafts[id] === undefined
      )
    )
  }
  const stillUnsaved = new Set(unsavedFileIds(state))
  return unsavedFileIds(pending).some((id) => !stillUnsaved.has(id))
}

const unsavedFileIds = ({ openFiles, editorDrafts }: AppState): string[] =>
  openFiles.flatMap(({ id, isDirty }) => (isDirty && editorDrafts[id] !== undefined ? [id] : []))

export function createPureClientDesktopOverlaySync(
  environmentId: string,
  options?: PureClientDesktopOverlaySyncOptions
): {
  sync: (state: AppState, force?: boolean) => void
  /** False when a text did not reach main; the next flush sends it again. */
  flush: (state: AppState) => Promise<boolean>
  /** Synchronous beforeunload patch extraction with rollback when staging or durability fails. */
  takeUnloadPatch: (state: AppState) => {
    readonly patch: PureClientDesktopOverlayPatch
    readonly rollback: () => void
  } | null
  hasUnconfirmedChanges: () => boolean
  pendingDiscards: () => [Set<string>, Set<string>] | null
  dispose: (flushStateBeforeDispose?: AppState) => void
} {
  const debounceMs = options?.debounceMs ?? DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS
  const sendPatch =
    options?.sendPatch ??
    ((envId: string, patch: PureClientDesktopOverlayPatch) =>
      window.api?.session?.savePureClientDesktopOverlay?.(envId, patch))

  // At the last change, sent or not.
  let lastSeen: ReturnType<typeof overlayFields> | null = null
  // As last compared for main; null compares them again.
  let flushedDraftFields: ReturnType<typeof draftFields> | null = null
  let flushedBrowserFields: ReturnType<typeof browserFields> | null = null
  let flushedSelectionFields: ReturnType<typeof selectionFields> | null = null

  let initializedSent = false
  let disposed = false
  let pendingState: AppState | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const sentDrafts = new Map<string, TrackedDraft>()
  const endedDrafts = new Set<string>()
  const failedDraftRemovals = new Set<string>()
  const startedDrafts = new Set<string>()
  const workspacesGone = new Set<string>()
  const inFlight = new Set<{
    patch: PureClientDesktopOverlayPatch
    removedAnnotationWorktrees: ReadonlyMap<string, string>
    sent: number
    promise: Promise<boolean>
  }>()
  const newestSend = new Map<string, number>()
  const sentPages = new Map<string, TrackedPages>()
  const sentMeta = new Map<string, PureClientDesktopBrowserTabMeta>()
  const sentAnnotations = new Map<string, TrackedAnnotations>()
  const sentSelection = new Map<string, PureClientTabSelection>()

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const armTimer = (state: AppState): void => {
    pendingState = state
    clearTimer()
    timer = setTimeout(() => ((timer = null), pendingState && flushState(pendingState)), debounceMs)
  }

  /** Only the patch's texts and annotations go out again with the next flush. */
  const resendAfterFailure = (
    patch: PureClientDesktopOverlayPatch,
    removedAnnotationWorktrees: ReadonlyMap<string, string>,
    sent: number
  ): void => {
    const held =
      options?.leftTexts && lastSeen ? heldDraftEntries(lastSeen, environmentId).drafts : null
    for (const [tabKey, file] of Object.entries(patch.draftsSet ?? {})) {
      sentDrafts.delete(tabKey)
      // Failures can arrive out of order; the newest text stays.
      if (held && !held.has(tabKey) && newestSend.get(tabKey) === sent) {
        options?.leftTexts?.set(tabKey, { file, sent })
      }
    }
    patch.draftsRemove?.forEach(
      (k) => !patch.draftsSet?.[k] && !sentDrafts.has(k) && failedDraftRemovals.add(k)
    )
    patch.draftsEnded?.forEach(
      (k) => void (options?.leftTexts?.delete(k), !sentDrafts.has(k) && endedDrafts.add(k))
    )
    for (const [pageId, entry] of Object.entries(patch.browserAnnotationsSet ?? {})) {
      if (sentAnnotations.get(pageId)?.ref === entry.annotations) {
        if (options?.leftTexts) {
          sentAnnotations.delete(pageId)
          continue
        }
        // Keep worktreeId so workspace departure still marks workspacesGone before retry.
        sentAnnotations.set(pageId, { ref: null, worktreeId: entry.worktreeId })
      }
    }
    for (const pageId of options?.leftTexts ? [] : (patch.browserAnnotationsRemove ?? [])) {
      if (!sentAnnotations.has(pageId)) {
        const worktreeId = removedAnnotationWorktrees.get(pageId)
        if (worktreeId) {
          sentAnnotations.set(pageId, { ref: null, worktreeId })
        }
      }
    }
    for (const key of patch.workspacesGone ?? []) {
      // Re-add only if the workspace is still missing; returning while the send was pending clears it.
      if (!hasServerWorkspaceInWindow(lastSeen?.groupsByWorktree, environmentId, key)) {
        workspacesGone.add(key)
      }
    }
    const resetPage = (k: string) =>
      sentPages.set(k, {
        pagesRef: sentPages.get(k)?.pagesRef ?? [],
        handlesRef: INVALIDATED_HANDLES,
        annotationsRef: {}
      })
    Object.keys(patch.browserPagesSet ?? {}).forEach(resetPage)
    patch.browserPagesRemove?.forEach(resetPage)
    Object.keys(patch.browserTabMetaSet ?? {}).forEach((k) => sentMeta.set(k, INVALIDATED_META))
    patch.browserTabMetaRemove?.forEach((k) => sentMeta.set(k, INVALIDATED_META))
    Object.keys(patch.tabSelectionSet ?? {}).forEach((k) => sentSelection.delete(k))
    flushedDraftFields = flushedBrowserFields = flushedSelectionFields = null
  }

  const buildPatch = (state: AppState, flushLeft = false) => {
    clearTimer()
    pendingState = null
    let leftOk = true
    const left = flushLeft ? options?.leftTexts : undefined
    if (left?.size) {
      const draftsSet = Object.fromEntries(
        [...left].map(([key, { file }]) => [key, { ...file, startedHere: true as const }])
      )
      left.clear()
      leftOk = send({ draftsSet }) && leftOk
      leftOk = send({ draftsRemove: Object.keys(draftsSet) }) && leftOk
    }
    if (options?.afterBackendLoss && !initializedSent) {
      heldDraftEntries(state, environmentId).drafts.forEach((_, key) => startedDrafts.add(key))
    }
    const drafts = draftFields(state)
    const draftsChanged =
      !initializedSent ||
      failedDraftRemovals.size > 0 ||
      endedDrafts.size > 0 ||
      !shallow(flushedDraftFields, drafts)
    flushedDraftFields = drafts
    let draftPatch = draftsChanged
      ? diffDraftOverlayEntries(
          state,
          environmentId,
          sentDrafts,
          (tabKey) =>
            !initializedSent && !options?.afterBackendLoss && hadTextOf(environmentId, tabKey),
          endedDrafts,
          startedDrafts
        )
      : {}
    if (draftsChanged && failedDraftRemovals.size > 0) {
      const extraRemove = [...failedDraftRemovals].filter(
        (k) => !sentDrafts.has(k) && !draftPatch.draftsRemove?.includes(k)
      )
      failedDraftRemovals.clear()
      if (extraRemove.length > 0) {
        draftPatch = {
          ...draftPatch,
          draftsRemove: [...(draftPatch.draftsRemove ?? []), ...extraRemove]
        }
      }
    }
    endedDrafts.clear()
    const removedAnnotationWorktrees = new Map<string, string>()
    const browser = browserFields(state)
    const browserChanged = !initializedSent || !shallow(flushedBrowserFields, browser)
    flushedBrowserFields = browser
    const browserPatch = browserChanged
      ? diffBrowserOverlayEntries(state, environmentId, sentPages, sentMeta, sentAnnotations, {
          isInitialSync: !initializedSent && !options?.afterBackendLoss,
          removedAnnotationWorktrees
        })
      : {}
    const selection = selectionFields(state)
    const selectionChanged = !initializedSent || !shallow(flushedSelectionFields, selection)
    flushedSelectionFields = selection
    const selectionPatch = selectionChanged
      ? diffTabSelectionEntries(state, environmentId, sentSelection)
      : {}
    const patch: PureClientDesktopOverlayPatch = {
      ...draftPatch,
      ...browserPatch,
      ...selectionPatch,
      ...(workspacesGone.size > 0 &&
      (draftPatch.draftsRemove ||
        browserPatch.browserPagesRemove ||
        browserPatch.browserAnnotationsRemove)
        ? { workspacesGone: [...workspacesGone] }
        : {})
    }
    for (const key of workspacesGone) {
      // A workspace whose texts leave with a later change is still missing then.
      if (
        patch.workspacesGone ||
        hasServerWorkspaceInWindow(state.groupsByWorktree, environmentId, key)
      ) {
        workspacesGone.delete(key)
      }
    }
    initializedSent = true
    return { patch, removedAnnotationWorktrees, leftOk }
  }

  const send = (
    patch: PureClientDesktopOverlayPatch,
    removedAnnotationWorktrees: ReadonlyMap<string, string> = new Map()
  ): boolean => {
    const sent = options?.leftTexts ? ++sends : 0
    void (sent && Object.keys(patch.draftsSet ?? {}).forEach((key) => newestSend.set(key, sent)))
    const fail = (): boolean => (
      inFlight.delete(entry),
      resendAfterFailure(patch, removedAnnotationWorktrees, sent),
      false
    )
    let sendResult: unknown
    try {
      sendResult = sendPatch(environmentId, patch)
    } catch {
      return (resendAfterFailure(patch, removedAnnotationWorktrees, sent), false)
    }
    const entry: typeof inFlight extends Set<infer T> ? T : never = {
      patch,
      removedAnnotationWorktrees,
      sent,
      promise: Promise.resolve(sendResult).then(
        (ok) => (ok === false ? fail() : (inFlight.delete(entry), true)),
        fail
      )
    }
    inFlight.add(entry)
    return true
  }

  const flushState = (state: AppState): boolean => {
    const { patch, removedAnnotationWorktrees, leftOk } = buildPatch(state, true)
    return Object.keys(patch).length ? send(patch, removedAnnotationWorktrees) && leftOk : leftOk
  }

  if (options?.initialState) {
    lastSeen = overlayFields(options.initialState)
    buildPatch(options.initialState)
  }
  options?.initialDraftChanges?.ended.forEach((k) => endedDrafts.add(k))
  options?.initialDraftChanges?.started.forEach((k) => startedDrafts.add(k))
  options?.initialDraftChanges?.removals?.forEach((k) => failedDraftRemovals.add(k))

  /** At every change, not at the send: a tab closed right after Save or Don't Save is gone by then, and a missing workspace can be back. */
  const noteDraftChanges = (state: AppState, flushPending = true): void => {
    if (flushPending && pendingState && endsUnsentEdit(pendingState, state)) {
      flushState(pendingState)
    }
    // After that send, which would take these along and forget them.
    if (state.groupsByWorktree !== lastSeen?.groupsByWorktree) {
      goneWorkspaces(state, environmentId, sentDrafts, sentPages, sentAnnotations).forEach((key) =>
        workspacesGone.add(key)
      )
    }
    if (
      lastSeen &&
      (state.openFiles !== lastSeen.openFiles ||
        (state.editorDrafts !== lastSeen.editorDrafts &&
          draftPresenceChanged(lastSeen.editorDrafts, state.editorDrafts)))
    ) {
      trackDraftChanges(
        lastSeen.openFiles,
        lastSeen.editorDrafts,
        state,
        environmentId,
        endedDrafts,
        startedDrafts
      )
    }
  }

  const hasUnsentChanges = (state: AppState): boolean =>
    pendingState !== null ||
    !initializedSent ||
    (options?.leftTexts?.size ?? 0) > 0 ||
    failedDraftRemovals.size > 0 ||
    endedDrafts.size > 0 ||
    !shallow(flushedDraftFields, draftFields(state)) ||
    !shallow(flushedBrowserFields, browserFields(state)) ||
    !shallow(flushedSelectionFields, selectionFields(state))

  const flush = async (state: AppState): Promise<boolean> => {
    let ok = true
    if (hasUnsentChanges(state)) {
      noteDraftChanges(state)
      lastSeen = overlayFields(state)
      ok = flushState(state)
    }
    const done = !(await Promise.all([...inFlight].map((i) => i.promise))).includes(false)
    return ok && done
  }

  const takeUnloadPatch = (state: AppState) => {
    if (!hasUnsentChanges(state) && inFlight.size === 0) {
      return null
    }
    inFlight.forEach((i) => resendAfterFailure(i.patch, i.removedAnnotationWorktrees, i.sent))
    noteDraftChanges(state, false)
    lastSeen = overlayFields(state)
    const { patch, removedAnnotationWorktrees } = buildPatch(state)
    if (Object.keys(patch).length === 0) {
      return null
    }
    let rolledBack = false
    return {
      patch,
      rollback: () => {
        if (rolledBack || disposed) {
          return
        }
        rolledBack = true
        resendAfterFailure(patch, removedAnnotationWorktrees, 0)
        const resume =
          pendingState ?? options?.readState?.() ?? options?.readStateForUnload?.() ?? state
        void (resume && debounceMs > 0 && armTimer(resume))
      }
    }
  }

  const onBeforeUnload = (): void => {
    const state = options?.readStateForUnload?.()
    if (state) {
      void flush(state)
    }
  }
  const hasUnloadListener =
    Boolean(options?.readStateForUnload) &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  if (hasUnloadListener) {
    window.addEventListener('beforeunload', onBeforeUnload)
  }

  return {
    sync: (state, force = false) => {
      if (!force && shallow(lastSeen, overlayFields(state))) {
        return
      }
      const groupsBefore = lastSeen?.groupsByWorktree
      if (
        pendingState &&
        pendingState.groupsByWorktree === groupsBefore &&
        Object.keys(groupsBefore ?? {}).some((key) => !state.groupsByWorktree[key])
      ) {
        // The workspace leaves with texts typed since the last send.
        flushState(pendingState)
      }
      noteDraftChanges(state)
      lastSeen = overlayFields(state)
      // A window that closes with its last tab must have told main before.
      if (force || debounceMs <= 0 || endedDrafts.size > 0) {
        flushState(state)
        return
      }
      armTimer(state)
    },
    flush,
    takeUnloadPatch,
    hasUnconfirmedChanges: () =>
      pendingState !== null ||
      inFlight.size > 0 ||
      !flushedDraftFields ||
      failedDraftRemovals.size > 0 ||
      endedDrafts.size > 0,
    pendingDiscards: (): [Set<string>, Set<string>] | null => {
      const [ended, removals] = [new Set(endedDrafts), new Set(failedDraftRemovals)]
      inFlight.forEach(({ patch: p }) => {
        p.draftsEnded?.forEach((k) => !sentDrafts.has(k) && ended.add(k))
        p.draftsRemove?.forEach((k) => !p.draftsSet?.[k] && !sentDrafts.has(k) && removals.add(k))
      })
      return ended.size || removals.size ? [ended, removals] : null
    },
    dispose: (flushBeforeDispose) => {
      disposed = true
      if (hasUnloadListener) {
        window.removeEventListener('beforeunload', onBeforeUnload)
      }
      if (flushBeforeDispose) {
        void flush(flushBeforeDispose)
      }
      if (initializedSent) {
        noteTextsHadAtDisconnect(environmentId, sentDrafts)
      }
      clearTimer()
      pendingState = null
    }
  }
}
