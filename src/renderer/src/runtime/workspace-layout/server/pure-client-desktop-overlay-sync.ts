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
import { drawsServerWorkspaceFrames } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { trackDraftChanges } from './ended-editor-drafts'
import { heldDraftEntries } from './held-draft-entries'
import { hadTextOf, noteTextsHadAtDisconnect } from './stored-texts-known-here'
import {
  diffBrowserOverlayEntries,
  diffDraftOverlayEntries,
  diffTabSelectionEntries,
  goneWorkspaces,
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
  /** Backend mode only. */
  readonly leftTexts?: UnsentLeftTexts
  /** The backend was lost since the last sync: everything held is this window's own text. */
  readonly afterBackendLoss?: boolean
  readonly debounceMs?: number
  readonly readStateForUnload?: () => AppState | null
  readonly sendPatch?: (environmentId: string, patch: PureClientDesktopOverlayPatch) => unknown
}

/** An edit saved or discarded within the delay: main must hear of it, or a moved text fills that file. */
function endsUnsentEdit(pending: AppState, state: AppState): boolean {
  if (state.openFiles === pending.openFiles && state.editorDrafts === pending.editorDrafts) {
    return false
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
  let pendingState: AppState | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const sentDrafts = new Map<string, TrackedDraft>()
  const endedDrafts = new Set<string>()
  const startedDrafts = new Set<string>()
  const workspacesGone = new Set<string>()
  let arrivals = Promise.resolve(true)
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
      if (held && !held.has(tabKey) && (options?.leftTexts?.get(tabKey)?.sent ?? 0) < sent) {
        options?.leftTexts?.set(tabKey, { file, sent })
      }
    }
    for (const tabKey of patch.draftsEnded ?? []) {
      options?.leftTexts?.delete(tabKey)
    }
    for (const [pageId, entry] of Object.entries(patch.browserAnnotationsSet ?? {})) {
      if (sentAnnotations.get(pageId)?.ref === entry.annotations) {
        if (options?.leftTexts) {
          // A repeated removal can erase a newer note in the window that took the page.
          sentAnnotations.delete(pageId)
        } else {
          sentAnnotations.set(pageId, { ref: null, worktreeId: entry.worktreeId })
        }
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
      if (!drawsServerWorkspaceFrames(lastSeen?.groupsByWorktree ?? {}, environmentId, key)) {
        workspacesGone.add(key)
      }
    }
    flushedDraftFields = null
    if (patch.browserAnnotationsSet || patch.browserAnnotationsRemove) {
      flushedBrowserFields = null
    }
  }

  const flushState = (state: AppState): void => {
    clearTimer()
    pendingState = null
    const left = options?.leftTexts
    if (left?.size) {
      const draftsSet = Object.fromEntries(
        [...left].map(([key, { file }]) => [key, { ...file, startedHere: true as const }])
      )
      left.clear()
      send({ draftsSet })
      send({ draftsRemove: Object.keys(draftsSet) })
    }
    if (options?.afterBackendLoss && !initializedSent) {
      heldDraftEntries(state, environmentId).drafts.forEach((_, key) => startedDrafts.add(key))
    }
    const drafts = draftFields(state)
    const draftsChanged = !initializedSent || !shallow(flushedDraftFields, drafts)
    flushedDraftFields = drafts
    const draftPatch = draftsChanged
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
        drawsServerWorkspaceFrames(state.groupsByWorktree, environmentId, key)
      ) {
        workspacesGone.delete(key)
      }
    }
    initializedSent = true
    if (Object.keys(patch).length === 0) {
      return
    }
    send(patch, removedAnnotationWorktrees)
  }

  const send = (
    patch: PureClientDesktopOverlayPatch,
    removedAnnotationWorktrees: ReadonlyMap<string, string> = new Map()
  ): void => {
    const earlier = arrivals
    const sent = options?.leftTexts ? ++sends : 0
    arrivals = Promise.resolve(sendPatch(environmentId, patch)).then(
      () => earlier,
      () => {
        resendAfterFailure(patch, removedAnnotationWorktrees, sent)
        return earlier.then(() => false)
      }
    )
  }

  /** At every change, not at the send: a tab closed right after Save or Don't Save is gone by then, and a missing workspace can be back. */
  const noteDraftChanges = (state: AppState): void => {
    if (pendingState && endsUnsentEdit(pendingState, state)) {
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
      (state.openFiles !== lastSeen.openFiles || state.editorDrafts !== lastSeen.editorDrafts)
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

  const flush = async (state: AppState): Promise<boolean> => {
    if (
      pendingState !== null ||
      !shallow(flushedDraftFields, draftFields(state)) ||
      !shallow(flushedBrowserFields, browserFields(state)) ||
      !shallow(flushedSelectionFields, selectionFields(state))
    ) {
      noteDraftChanges(state)
      lastSeen = overlayFields(state)
      flushState(state)
    }
    const sent = arrivals
    const delivered = await sent
    if (arrivals === sent) {
      arrivals = Promise.resolve(true)
    }
    return delivered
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
      pendingState = state
      clearTimer()
      timer = setTimeout(() => {
        timer = null
        if (pendingState) {
          flushState(pendingState)
        }
      }, debounceMs)
    },
    flush,
    dispose: (flushBeforeDispose) => {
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
