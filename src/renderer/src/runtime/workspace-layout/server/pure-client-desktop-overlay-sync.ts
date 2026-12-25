// Incrementally push desktop-only view content (local webview pages, unsaved editor drafts, shown tabs) for a
// frozen pure-client paired server to main's separate desktop overlay store, debounced per tab.

import type { AppState } from '@/store/types'
import type {
  PureClientDesktopBrowserTabMeta,
  PureClientDesktopOverlayPatch,
  PureClientTabSelection
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-identity'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import { trackDraftChanges } from './ended-editor-drafts'
import {
  diffBrowserOverlayEntries,
  diffDraftOverlayEntries,
  diffTabSelectionEntries,
  type TrackedDraft,
  type TrackedPages
} from './pure-client-desktop-overlay-diff'

export const DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS = 500

export type PureClientDesktopOverlaySyncOptions = {
  readonly debounceMs?: number
  readonly readStateForUnload?: () => AppState | null
  readonly sendPatch?: (environmentId: string, patch: PureClientDesktopOverlayPatch) => void
}

/** An edit saved or discarded within the delay: main must hear of it, or a moved text fills that file. */
function endsUnsentEdit(pending: AppState, state: AppState): boolean {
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
  flush: (state: AppState) => void
  dispose: (flushStateBeforeDispose?: AppState) => void
} {
  const debounceMs = options?.debounceMs ?? DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS
  const sendPatch =
    options?.sendPatch ??
    ((envId: string, patch: PureClientDesktopOverlayPatch) => {
      void window.api?.session?.savePureClientDesktopOverlay?.(envId, patch)?.catch?.(() => {})
    })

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
  const sentPages = new Map<string, TrackedPages>()
  const sentMeta = new Map<string, PureClientDesktopBrowserTabMeta>()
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
        // Only the main window reads the stored texts at start; elsewhere a clean file may have one waiting.
        !initializedSent && currentWindowKey() === MAIN_WINDOW_KEY,
        endedDrafts,
        startedDrafts
      )
    }
    endedDrafts.clear()
    let browserPatch: Pick<
      PureClientDesktopOverlayPatch,
      'browserPagesSet' | 'browserPagesRemove' | 'browserTabMetaSet' | 'browserTabMetaRemove'
    > = {}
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
      browserPatch = diffBrowserOverlayEntries(state, environmentId, sentPages, sentMeta)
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
      ...selectionPatch
    }
    initializedSent = true
    if (Object.keys(patch).length === 0) {
      return
    }
    sendPatch(environmentId, patch)
  }

  /** At every change, not at the send: a tab closed right after Save or Don't Save is gone by then. */
  const noteDraftChanges = (state: AppState): void => {
    if (
      lastSeenOpenFiles &&
      lastSeenDrafts &&
      (state.openFiles !== lastSeenOpenFiles || state.editorDrafts !== lastSeenDrafts)
    ) {
      if (pendingState && endsUnsentEdit(pendingState, state)) {
        flushState(pendingState)
      }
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

  const flush = (state: AppState): void => {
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
  }

  const onBeforeUnload = (): void => {
    const state = options?.readStateForUnload?.()
    if (state) {
      flush(state)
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
        flush(flushBeforeDispose)
      }
      clearTimer()
      pendingState = null
    }
  }
}
