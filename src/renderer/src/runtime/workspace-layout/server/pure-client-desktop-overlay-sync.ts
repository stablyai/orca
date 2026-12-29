// Incrementally push desktop-only view content (local webview pages, unsaved editor drafts, shown tabs) for a
// frozen pure-client paired server to main's separate desktop overlay store, debounced per tab.

import type { AppState } from '@/store/types'
import type {
  PureClientDesktopBrowserTabMeta,
  PureClientDesktopOverlayPatch,
  PureClientTabSelection
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { drawsServerWorkspaceFrames } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { trackDraftChanges } from './ended-editor-drafts'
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

export type PureClientDesktopOverlaySyncOptions = {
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

  let lastSeenPages: AppState['browserPagesByWorkspace'] | null = null
  let lastSeenHandles: AppState['remoteBrowserPageHandlesByPageId'] | null = null
  let lastSeenAnnotations: AppState['browserAnnotationsByPageId'] | null = null
  let lastSeenBrowserTabs: AppState['browserTabsByWorktree'] | null = null
  let lastSeenOpenFiles: AppState['openFiles'] | null = null
  let lastSeenDrafts: AppState['editorDrafts'] | null = null
  let lastSeenStranded: AppState['strandedEditorDrafts'] | null = null
  let lastSeenGroups: AppState['groupsByWorktree'] | null = null
  let lastSeenActiveGroups: AppState['activeGroupIdByWorktree'] | null = null
  let flushedPages: AppState['browserPagesByWorkspace'] | null = null
  let flushedHandles: AppState['remoteBrowserPageHandlesByPageId'] | null = null
  let flushedAnnotations: AppState['browserAnnotationsByPageId'] | null = null
  let flushedBrowserTabs: AppState['browserTabsByWorktree'] | null = null
  let flushedOpenFiles: AppState['openFiles'] | null = null
  let flushedDrafts: AppState['editorDrafts'] | null = null
  let flushedStranded: AppState['strandedEditorDrafts'] | null = null
  let flushedGroups: AppState['groupsByWorktree'] | null = null
  let flushedActiveGroups: AppState['activeGroupIdByWorktree'] | null = null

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

  const flushState = (state: AppState): void => {
    clearTimer()
    pendingState = null
    let draftPatch: ReturnType<typeof diffDraftOverlayEntries> = {}
    if (
      !initializedSent ||
      state.openFiles !== flushedOpenFiles ||
      state.editorDrafts !== flushedDrafts ||
      state.strandedEditorDrafts !== flushedStranded
    ) {
      flushedOpenFiles = state.openFiles
      flushedDrafts = state.editorDrafts
      flushedStranded = state.strandedEditorDrafts
      draftPatch = diffDraftOverlayEntries(
        state,
        environmentId,
        sentDrafts,
        (tabKey) => !initializedSent && hadTextOf(environmentId, tabKey),
        endedDrafts,
        startedDrafts
      )
    }
    endedDrafts.clear()
    let browserPatch: Pick<
      PureClientDesktopOverlayPatch,
      | 'browserPagesSet'
      | 'browserPagesRemove'
      | 'browserTabMetaSet'
      | 'browserTabMetaRemove'
      | 'browserAnnotationsSet'
      | 'browserAnnotationsRemove'
    > = {}
    const removedAnnotationWorktrees = new Map<string, string>()
    if (
      !initializedSent ||
      state.browserPagesByWorkspace !== flushedPages ||
      state.remoteBrowserPageHandlesByPageId !== flushedHandles ||
      state.browserAnnotationsByPageId !== flushedAnnotations ||
      state.browserTabsByWorktree !== flushedBrowserTabs
    ) {
      flushedPages = state.browserPagesByWorkspace
      flushedHandles = state.remoteBrowserPageHandlesByPageId
      flushedAnnotations = state.browserAnnotationsByPageId
      flushedBrowserTabs = state.browserTabsByWorktree
      browserPatch = diffBrowserOverlayEntries(
        state,
        environmentId,
        sentPages,
        sentMeta,
        sentAnnotations,
        {
          isInitialSync: !initializedSent,
          removedAnnotationWorktrees
        }
      )
    }
    let selectionPatch: Pick<PureClientDesktopOverlayPatch, 'tabSelectionSet'> = {}
    if (
      !initializedSent ||
      state.groupsByWorktree !== flushedGroups ||
      state.activeGroupIdByWorktree !== flushedActiveGroups
    ) {
      flushedGroups = state.groupsByWorktree
      flushedActiveGroups = state.activeGroupIdByWorktree
      selectionPatch = diffTabSelectionEntries(state, environmentId, sentSelection)
    }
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
    const earlier = arrivals
    arrivals = Promise.resolve(sendPatch(environmentId, patch)).then(
      () => earlier,
      () => {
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
          if (!drawsServerWorkspaceFrames(lastSeenGroups ?? {}, environmentId, key)) {
            workspacesGone.add(key)
          }
        }
        flushedOpenFiles = null
        if (patch.browserAnnotationsSet || patch.browserAnnotationsRemove) {
          flushedAnnotations = null
        }
        return false
      }
    )
  }

  /** At every change, not at the send: a tab closed right after Save or Don't Save is gone by then, and a missing workspace can be back. */
  const noteDraftChanges = (state: AppState): void => {
    if (pendingState && endsUnsentEdit(pendingState, state)) {
      flushState(pendingState)
    }
    // After that send, which would take these along and forget them.
    if (state.groupsByWorktree !== lastSeenGroups) {
      goneWorkspaces(state, environmentId, sentDrafts, sentPages, sentAnnotations).forEach((key) =>
        workspacesGone.add(key)
      )
    }
    if (
      lastSeenOpenFiles &&
      lastSeenDrafts &&
      (state.openFiles !== lastSeenOpenFiles || state.editorDrafts !== lastSeenDrafts)
    ) {
      trackDraftChanges(
        lastSeenOpenFiles,
        lastSeenDrafts,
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
      state.browserPagesByWorkspace !== flushedPages ||
      state.remoteBrowserPageHandlesByPageId !== flushedHandles ||
      state.browserAnnotationsByPageId !== flushedAnnotations ||
      state.browserTabsByWorktree !== flushedBrowserTabs ||
      state.openFiles !== flushedOpenFiles ||
      state.editorDrafts !== flushedDrafts ||
      state.strandedEditorDrafts !== flushedStranded ||
      state.groupsByWorktree !== flushedGroups ||
      state.activeGroupIdByWorktree !== flushedActiveGroups
    ) {
      noteDraftChanges(state)
      lastSeenPages = state.browserPagesByWorkspace
      lastSeenHandles = state.remoteBrowserPageHandlesByPageId
      lastSeenAnnotations = state.browserAnnotationsByPageId
      lastSeenBrowserTabs = state.browserTabsByWorktree
      lastSeenOpenFiles = state.openFiles
      lastSeenDrafts = state.editorDrafts
      lastSeenStranded = state.strandedEditorDrafts
      lastSeenGroups = state.groupsByWorktree
      lastSeenActiveGroups = state.activeGroupIdByWorktree
      flushState(state)
    }
    const sent = arrivals
    arrivals = Promise.resolve(true)
    return sent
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
      if (
        !force &&
        state.browserPagesByWorkspace === lastSeenPages &&
        state.remoteBrowserPageHandlesByPageId === lastSeenHandles &&
        state.browserAnnotationsByPageId === lastSeenAnnotations &&
        state.browserTabsByWorktree === lastSeenBrowserTabs &&
        state.openFiles === lastSeenOpenFiles &&
        state.editorDrafts === lastSeenDrafts &&
        state.strandedEditorDrafts === lastSeenStranded &&
        state.groupsByWorktree === lastSeenGroups &&
        state.activeGroupIdByWorktree === lastSeenActiveGroups
      ) {
        return
      }
      if (
        pendingState?.groupsByWorktree === lastSeenGroups &&
        Object.keys(lastSeenGroups ?? {}).some((key) => !state.groupsByWorktree[key])
      ) {
        // The workspace leaves with texts typed since the last send.
        flushState(pendingState)
      }
      noteDraftChanges(state)
      lastSeenPages = state.browserPagesByWorkspace
      lastSeenHandles = state.remoteBrowserPageHandlesByPageId
      lastSeenAnnotations = state.browserAnnotationsByPageId
      lastSeenBrowserTabs = state.browserTabsByWorktree
      lastSeenOpenFiles = state.openFiles
      lastSeenDrafts = state.editorDrafts
      lastSeenStranded = state.strandedEditorDrafts
      lastSeenGroups = state.groupsByWorktree
      lastSeenActiveGroups = state.activeGroupIdByWorktree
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
