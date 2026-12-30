// Incrementally push desktop-only view content (local webview pages, unsaved editor drafts, shown tabs) for a
// frozen pure-client paired server to main's separate desktop overlay store, debounced per tab.

import type { AppState } from '@/store/types'
import type {
  PureClientDesktopBrowserTabMeta,
  PureClientDesktopOverlayPatch,
  PureClientTabSelection
} from '#shared/workspace-session/pure-client-desktop-overlay'
import { shallow } from '@/store/shallow'
import { trackDraftChanges } from './ended-editor-drafts'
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

export type PureClientDesktopOverlaySyncOptions = {
  readonly debounceMs?: number
  readonly initialState?: AppState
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
  /** Synchronous beforeunload patch extraction with rollback when staging fails. */
  takeUnloadPatch: (state: AppState) => {
    readonly patch: PureClientDesktopOverlayPatch
    readonly rollback: () => void
  } | null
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
    removedAnnotationWorktrees: ReadonlyMap<string, string>
  ): void => {
    for (const tabKey of Object.keys(patch.draftsSet ?? {})) {
      sentDrafts.delete(tabKey)
    }
    for (const [pageId, entry] of Object.entries(patch.browserAnnotationsSet ?? {})) {
      if (sentAnnotations.get(pageId)?.ref === entry.annotations) {
        // Keep worktreeId so workspace departure still marks workspacesGone before retry.
        sentAnnotations.set(pageId, { ref: null, worktreeId: entry.worktreeId })
      }
    }
    for (const pageId of patch.browserAnnotationsRemove ?? []) {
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
    flushedDraftFields = null
    if (patch.browserAnnotationsSet || patch.browserAnnotationsRemove) {
      flushedBrowserFields = null
    }
  }

  const buildPatch = (
    state: AppState
  ): {
    readonly patch: PureClientDesktopOverlayPatch
    readonly removedAnnotationWorktrees: Map<string, string>
  } => {
    clearTimer()
    pendingState = null
    const drafts = draftFields(state)
    const draftsChanged = !initializedSent || !shallow(flushedDraftFields, drafts)
    flushedDraftFields = drafts
    const draftPatch = draftsChanged
      ? diffDraftOverlayEntries(
          state,
          environmentId,
          sentDrafts,
          (tabKey) => !initializedSent && hadTextOf(environmentId, tabKey),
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
          isInitialSync: !initializedSent,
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
    return { patch, removedAnnotationWorktrees }
  }

  const flushState = (state: AppState): void => {
    const { patch, removedAnnotationWorktrees } = buildPatch(state)
    if (Object.keys(patch).length === 0) {
      return
    }
    const earlier = arrivals
    arrivals = Promise.resolve(sendPatch(environmentId, patch)).then(
      (accepted) => {
        if (accepted === false) {
          resendAfterFailure(patch, removedAnnotationWorktrees)
          return false
        }
        return earlier
      },
      () => {
        resendAfterFailure(patch, removedAnnotationWorktrees)
        return false
      }
    )
  }

  if (options?.initialState) {
    lastSeen = overlayFields(options.initialState)
    buildPatch(options.initialState)
  }

  const recordNonSendingDraftChanges = (state: AppState): void => {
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

  /** At every change, not at the send: a tab closed right after Save or Don't Save is gone by then, and a missing workspace can be back. */
  const noteDraftChanges = (state: AppState): void => {
    if (pendingState && endsUnsentEdit(pendingState, state)) {
      flushState(pendingState)
    }
    // After that send, which would take these along and forget them.
    recordNonSendingDraftChanges(state)
  }

  const hasUnsentChanges = (state: AppState): boolean =>
    pendingState !== null ||
    !initializedSent ||
    !shallow(flushedDraftFields, draftFields(state)) ||
    !shallow(flushedBrowserFields, browserFields(state)) ||
    !shallow(flushedSelectionFields, selectionFields(state))

  const flush = async (state: AppState): Promise<boolean> => {
    if (hasUnsentChanges(state)) {
      noteDraftChanges(state)
      lastSeen = overlayFields(state)
      flushState(state)
    }
    const sent = arrivals
    arrivals = Promise.resolve(true)
    return sent
  }

  const takeUnloadPatch = (
    state: AppState
  ): {
    readonly patch: PureClientDesktopOverlayPatch
    readonly rollback: () => void
  } | null => {
    if (!hasUnsentChanges(state)) {
      return null
    }
    const prevLastSeen = lastSeen
    const prevInitializedSent = initializedSent
    const maps: [Map<string, unknown>, Map<string, unknown>][] = [
      [sentDrafts, new Map(sentDrafts)],
      [sentPages, new Map(sentPages)],
      [sentMeta, new Map(sentMeta)],
      [sentAnnotations, new Map(sentAnnotations)],
      [sentSelection, new Map(sentSelection)]
    ]
    const sets: [Set<string>, Set<string>][] = [
      [endedDrafts, new Set(endedDrafts)],
      [startedDrafts, new Set(startedDrafts)],
      [workspacesGone, new Set(workspacesGone)]
    ]
    recordNonSendingDraftChanges(state)
    lastSeen = overlayFields(state)
    const { patch } = buildPatch(state)
    if (Object.keys(patch).length === 0) {
      return null
    }
    return {
      patch,
      rollback: () => {
        lastSeen = prevLastSeen
        initializedSent = prevInitializedSent
        flushedDraftFields = null
        flushedBrowserFields = null
        flushedSelectionFields = null
        for (const [target, prev] of maps) {
          target.clear()
          prev.forEach((value, key) => target.set(key, value))
        }
        for (const [target, prev] of sets) {
          target.clear()
          prev.forEach((key) => target.add(key))
        }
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
    takeUnloadPatch,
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
