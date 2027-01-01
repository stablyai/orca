// Incrementally push desktop-only view content (local webview pages, unsaved editor drafts, shown tabs) for a
// frozen pure-client paired server to main's separate desktop overlay store, debounced per tab.

import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { pureClientDraftTabKey } from '#shared/workspace-session/pure-client-desktop-overlay'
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

/** A failed text whose tab left. Then null while awaiting handover, or the in-flight removal. */
export type UnsentLeftTexts = Map<string, PureClientDraft | null | Promise<unknown>>
let sends = 0

export type PureClientDesktopOverlaySyncOptions = {
  readonly leftTexts?: UnsentLeftTexts
  readonly debounceMs?: number
  readonly isLive?: () => boolean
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
  finishDetached: () => void
  detach: () => void
  recover: (state: AppState) => void
  sync: (state: AppState, force?: boolean) => void
  /** False when a text did not reach main; the next flush sends it again. */
  flush: (state: AppState) => Promise<boolean>
  dispose: (flushStateBeforeDispose?: AppState) => void
} {
  const debounceMs = options?.debounceMs ?? DEFAULT_OVERLAY_SYNC_DEBOUNCE_MS
  const isLive = options?.isLive ?? (() => true)
  const sendPatch =
    options?.sendPatch ??
    ((envId: string, patch: PureClientDesktopOverlayPatch) =>
      window.api?.session?.savePureClientDesktopOverlay?.(envId, patch))

  // At the last change, sent or not.
  let lastSeen = options?.initialState ? overlayFields(options.initialState) : null
  // As last compared for main; null compares them again.
  let flushedDraftFields: ReturnType<typeof draftFields> | null = null
  let flushedBrowserFields: ReturnType<typeof browserFields> | null = null
  let flushedSelectionFields: ReturnType<typeof selectionFields> | null = null

  let afterBackendLoss = false
  let initializedSent = false
  let pendingState: AppState | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const sentDrafts = new Map<string, TrackedDraft>()
  const endedDrafts = new Set<string>()
  const startedDrafts = new Set<string>()
  const workspacesGone = new Set<string>()
  let arrivals = Promise.resolve(true)
  const newestSend = new Map<string, number>()
  const sentPages = new Map<string, TrackedPages>()
  const sentMeta = new Map<string, PureClientDesktopBrowserTabMeta>()
  const sentAnnotations = new Map<string, TrackedAnnotations>()
  const sentSelection = new Map<string, PureClientTabSelection>()

  const initial = lastSeen && heldDraftEntries(lastSeen, environmentId).drafts
  if (initial?.size) {
    lastSeen = null
    const workspaceKeys = [...new Set([...initial.values()].map((file) => file.worktreeId))]
    const host = toRuntimeExecutionHostId(environmentId)
    const read = window.api?.session?.get?.(host, { workspaceKeys }).catch(() => null)
    void read?.then((saved) => {
      for (const entry of workspaceKeys.flatMap((id) => saved?.openFilesByWorktree?.[id] ?? [])) {
        const key = pureClientDraftTabKey(entry.worktreeId, entry.filePath)
        const draft = entry.dirtyDraftContent
        if (pendingState === options?.initialState && draft !== undefined && initial.has(key)) {
          sentDrafts.set(key, { draft, entry, inTab: !initial.get(key)?.waiting })
        }
      }
    })
  }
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
      if (held && !held.has(tabKey) && newestSend.get(tabKey) === sent) {
        options?.leftTexts?.set(tabKey, file)
      }
    }
    patch.draftsEnded?.forEach((key) => options?.leftTexts?.delete(key))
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
      const { tabKeys } = heldDraftEntries(state, environmentId)
      const draftsSet: Record<string, PureClientDraft> = {}
      for (const [key, file] of left) {
        if (tabKeys.has(key) || endedDrafts.has(key)) {
          left.delete(key)
        } else if (file && !(file instanceof Promise)) {
          draftsSet[key] = { ...file, startedHere: true }
          left.set(key, null)
        }
      }
      if (Object.keys(draftsSet).length) {
        send({ draftsSet })
      }
      const draftsRemove = [...left.keys()].filter((key) => left.get(key) === null)
      if (isLive() && draftsRemove.length) {
        const removal = send({ draftsRemove })
        draftsRemove.forEach((key) => {
          left.set(key, removal)
          if (sentDrafts.delete(key)) {
            flushedDraftFields = null
          }
        })
        void removal
          .catch(() => false)
          .then((ok) => {
            const pending = draftsRemove.filter((key) => left.get(key) === removal)
            pending.forEach((key) => (ok === true ? left.delete(key) : left.set(key, null)))
          })
      }
    }
    if (afterBackendLoss && !initializedSent) {
      heldDraftEntries(state, environmentId).drafts.forEach((_, key) => startedDrafts.add(key))
    }
    const live = isLive()
    const isInitialLive = live && !initializedSent && !afterBackendLoss
    const drafts = draftFields(state)
    const draftsChanged = !flushedDraftFields || !shallow(flushedDraftFields, drafts)
    flushedDraftFields = drafts
    const draftPatch = draftsChanged
      ? diffDraftOverlayEntries(
          state,
          environmentId,
          sentDrafts,
          (tabKey) => isInitialLive && hadTextOf(environmentId, tabKey),
          endedDrafts,
          startedDrafts,
          live
        )
      : {}
    endedDrafts.clear()
    const removedAnnotationWorktrees = new Map<string, string>()
    const browser = browserFields(state)
    const browserChanged = live && (!initializedSent || !shallow(flushedBrowserFields, browser))
    const browserPatch = browserChanged
      ? diffBrowserOverlayEntries(state, environmentId, sentPages, sentMeta, sentAnnotations, {
          isInitialSync: isInitialLive,
          removedAnnotationWorktrees
        })
      : {}
    const selection = selectionFields(state)
    const selectionChanged =
      live && (!initializedSent || !shallow(flushedSelectionFields, selection))
    const selectionPatch = selectionChanged
      ? diffTabSelectionEntries(state, environmentId, sentSelection)
      : {}
    const patch: PureClientDesktopOverlayPatch = {
      ...draftPatch,
      ...browserPatch,
      ...selectionPatch,
      ...(live &&
      workspacesGone.size > 0 &&
      (draftPatch.draftsRemove ||
        browserPatch.browserPagesRemove ||
        browserPatch.browserAnnotationsRemove)
        ? { workspacesGone: [...workspacesGone] }
        : {})
    }
    for (const key of live ? workspacesGone : []) {
      // A workspace whose texts leave with a later change is still missing then.
      if (
        patch.workspacesGone ||
        drawsServerWorkspaceFrames(state.groupsByWorktree, environmentId, key)
      ) {
        workspacesGone.delete(key)
      }
    }
    if (live) {
      flushedBrowserFields = browser
      flushedSelectionFields = selection
      initializedSent = true
    }
    if (Object.keys(patch).length === 0) {
      return
    }
    send(patch, removedAnnotationWorktrees)
  }

  const send = (
    patch: PureClientDesktopOverlayPatch,
    removedAnnotationWorktrees = new Map<string, string>()
  ): Promise<unknown> => {
    const earlier = arrivals
    const sent = options?.leftTexts ? ++sends : 0
    Object.keys(patch.draftsSet ?? {}).forEach((key) => newestSend.set(key, sent))
    const fail = (): Promise<boolean> => (
      resendAfterFailure(patch, removedAnnotationWorktrees, sent),
      earlier.then(() => false)
    )
    const result = Promise.resolve(sendPatch(environmentId, patch))
    arrivals = result.then((ok) => (ok === true ? earlier : fail()), fail)
    return result
  }

  /** At every change, not at the send: a tab closed right after Save or Don't Save is gone by then, and a missing workspace can be back. */
  const noteDraftChanges = (state: AppState): void => {
    if (pendingState && endsUnsentEdit(pendingState, state)) {
      flushState(pendingState)
    }
    // After that send, which would take these along and forget them.
    if (isLive() && state.groupsByWorktree !== lastSeen?.groupsByWorktree) {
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
      (isLive() &&
        (!shallow(flushedBrowserFields, browserFields(state)) ||
          !shallow(flushedSelectionFields, selectionFields(state))))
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
    finishDetached: () => {
      if (pendingState) {
        flushState(pendingState)
      }
    },
    detach: () => {
      noteTextsHadAtDisconnect(environmentId, sentDrafts)
      sentPages.clear()
      sentMeta.clear()
      sentAnnotations.clear()
      sentSelection.clear()
      workspacesGone.clear()
      flushedBrowserFields = null
      flushedSelectionFields = null
    },
    recover: (state) => {
      afterBackendLoss = true
      initializedSent = false
      sentDrafts.clear()
      flushedDraftFields = null
      void flush(state)
    },
    sync: (state, force = false) => {
      force &&= Boolean(lastSeen || !options?.initialState || !window.api?.session?.get)
      if (!force && shallow(lastSeen, overlayFields(state))) {
        return
      }
      const groupsBefore = lastSeen?.groupsByWorktree
      if (
        isLive() &&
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
