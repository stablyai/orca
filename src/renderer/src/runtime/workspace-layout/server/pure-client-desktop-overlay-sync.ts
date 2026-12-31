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
import { changedRecordKeys } from '@/store/keyed-subscriptions/keyed-entity-store'
import { onPureClientPartitionUnfrozen } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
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

type KeyOrder = { latest: number; inFlight: number }
type EnvOrder = { retired: boolean; keys: Map<string, KeyOrder> }
type DraftOp = { readonly epoch: EnvOrder; readonly tokens: Map<string, number>; done: boolean }
const draftOrderByEnv = new Map<string, EnvOrder>()
let unsubOrderUnfreeze: (() => void) | null = null
const detachOrderIfEmpty = () =>
  void (
    !draftOrderByEnv.size &&
    unsubOrderUnfreeze &&
    (unsubOrderUnfreeze(), (unsubOrderUnfreeze = null))
  )
const retireEnvOrder = (envId: string) => {
  const epoch = draftOrderByEnv.get(envId)
  void (epoch && ((epoch.retired = true), draftOrderByEnv.delete(envId), detachOrderIfEmpty()))
}
const beginDraftOp = (envId: string, patch: P, left?: UnsentLeftTexts): DraftOp | null => {
  const endKeys = patch.draftsEnded ?? []
  const bumped = new Set([...Object.keys(patch.draftsSet ?? {}), ...endKeys])
  const pureRem = (patch.draftsRemove ?? []).filter((k) => !bumped.has(k))
  endKeys.forEach((k) => left?.delete(k))
  if (!bumped.size && !pureRem.length) {
    return null
  }
  const epoch =
    draftOrderByEnv.get(envId) ??
    draftOrderByEnv.set(envId, { retired: false, keys: new Map() }).get(envId)!
  unsubOrderUnfreeze ??= onPureClientPartitionUnfrozen(retireEnvOrder)
  const [tokens, seq] = [new Map<string, number>(), bumped.size ? ++sends : 0]
  const bump = (k: string, nextSeq?: number) => {
    const rec = epoch.keys.get(k) ?? { latest: 0, inFlight: 0 }
    if (nextSeq !== undefined) {
      rec.latest = nextSeq
    }
    rec.inFlight += 1
    epoch.keys.set(k, rec)
    tokens.set(k, rec.latest)
  }
  bumped.forEach((k) => bump(k, seq))
  pureRem.forEach((k) => bump(k))
  return { epoch, tokens, done: false }
}
const isCurrentDraftOp = (op: DraftOp | null, key: string): boolean =>
  Boolean(op && !op.epoch.retired && op.epoch.keys.get(key)?.latest === op.tokens.get(key))
const finishDraftOp = (envId: string, op: DraftOp | null): void => {
  if (!op || op.done) {
    return
  }
  op.done = true
  op.tokens.forEach((_, k) => {
    const rec = op.epoch.keys.get(k)
    void (rec && --rec.inFlight <= 0 && op.epoch.keys.delete(k))
  })
  if (!op.epoch.retired && !op.epoch.keys.size && draftOrderByEnv.get(envId) === op.epoch) {
    draftOrderByEnv.delete(envId)
    detachOrderIfEmpty()
  }
}

type P = PureClientDesktopOverlayPatch
type RS = ReadonlySet<string>
type Sl = readonly [
  AppState['openFiles'],
  AppState['strandedEditorDrafts'],
  AppState['browserPagesByWorkspace']
]
type Fly = [P, Promise<boolean>]
export type PureClientDesktopOverlaySyncOptions = {
  readonly leftTexts?: UnsentLeftTexts
  readonly afterBackendLoss?: boolean
  readonly debounceMs?: number
  readonly initialState?: AppState
  readonly initialSlice?: Sl
  readonly initialDraftChanges?: readonly [RS, RS, RS?]
  readonly readState?: () => AppState | null
  readonly readStateForUnload?: () => AppState | null
  readonly sendPatch?: (environmentId: string, patch: P) => unknown
}

const INVALIDATED_META = { sessionProfileId: '\0', sessionPartition: '\0' }
const draftPresenceChanged = (a: AppState['editorDrafts'], b: AppState['editorDrafts']) =>
  changedRecordKeys(a, b).some((id) => (a[id] !== undefined) !== (b[id] !== undefined))

/** An edit saved or discarded within the delay: main must hear of it, or a moved text fills that file. */
function endsUnsentEdit(pending: AppState, state: AppState): boolean {
  if (state.openFiles === pending.openFiles) {
    const [a, b] = [pending.editorDrafts, state.editorDrafts]
    return (
      a !== b && changedRecordKeys(a, b).some((id) => a[id] !== undefined && b[id] === undefined)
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
  let pendingState: AppState | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const sentDrafts = new Map<string, TrackedDraft>()
  const endedDrafts = new Set<string>()
  const failedRemovals = new Set<string>()
  const startedDrafts = new Set<string>()
  const workspacesGone = new Set<string>()
  const inFlight = new Set<Fly>()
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

  const armTimer = (s: AppState) => {
    pendingState = s
    clearTimer()
    timer = setTimeout(() => ((timer = null), pendingState && flushState(pendingState)), debounceMs)
  }

  /** Only the patch's texts and annotations go out again with the next flush. */
  const resendAfterFailure = (
    patch: PureClientDesktopOverlayPatch,
    removedAnnotationWorktrees: ReadonlyMap<string, string>,
    op: DraftOp | null,
    sendLeft?: UnsentLeftTexts
  ): void => {
    const left = options?.leftTexts ?? sendLeft
    const live = options?.readState?.() ?? lastSeen
    const held = left && live ? heldDraftEntries(live, environmentId).drafts : null
    for (const [tabKey, file] of Object.entries(patch.draftsSet ?? {})) {
      if (!isCurrentDraftOp(op, tabKey)) {
        continue
      }
      sentDrafts.delete(tabKey)
      // Failures can arrive out of order; only the current generation's text stays.
      if (held && !held.has(tabKey)) {
        left?.set(tabKey, { file, sent: op?.tokens.get(tabKey) ?? 0 })
      }
    }
    patch.draftsRemove?.forEach(
      (k) =>
        !patch.draftsSet?.[k] &&
        isCurrentDraftOp(op, k) &&
        !sentDrafts.has(k) &&
        failedRemovals.add(k)
    )
    patch.draftsEnded?.forEach(
      (k) =>
        void (
          isCurrentDraftOp(op, k) && (left?.delete(k), !sentDrafts.has(k) && endedDrafts.add(k))
        )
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
      if (!hasServerWorkspaceInWindow(live?.groupsByWorktree, environmentId, key)) {
        workspacesGone.add(key)
      }
    }
    const keys = (o?: object, a?: readonly string[]) => [...Object.keys(o ?? {}), ...(a ?? [])]
    keys(patch.browserPagesSet, patch.browserPagesRemove).forEach((k) => {
      const pagesRef = sentPages.get(k)?.pagesRef ?? []
      sentPages.set(k, { pagesRef, handlesRef: {}, annotationsRef: {} })
    })
    keys(patch.browserTabMetaSet, patch.browserTabMetaRemove).forEach((k) =>
      sentMeta.set(k, INVALIDATED_META)
    )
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
      !!(failedRemovals.size || endedDrafts.size) ||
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
    if (draftsChanged && failedRemovals.size) {
      const rm = draftPatch.draftsRemove ?? []
      const extra = [...failedRemovals].filter((k) => !sentDrafts.has(k) && !rm.includes(k))
      failedRemovals.clear()
      void (extra.length && (draftPatch = { ...draftPatch, draftsRemove: [...rm, ...extra] }))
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

  const send = (patch: P, rem: ReadonlyMap<string, string> = new Map()): boolean => {
    const [sendLeft, op] = [
      options?.leftTexts,
      beginDraftOp(environmentId, patch, options?.leftTexts)
    ]
    const fail = () => (
      inFlight.delete(entry),
      resendAfterFailure(patch, rem, op, sendLeft),
      finishDraftOp(environmentId, op),
      false
    )
    let res: unknown
    try {
      res = sendPatch(environmentId, patch)
    } catch {
      resendAfterFailure(patch, rem, op, sendLeft)
      finishDraftOp(environmentId, op)
      return false
    }
    const q = Promise.resolve(res).then(
      (ok) =>
        ok === false ? fail() : (inFlight.delete(entry), finishDraftOp(environmentId, op), true),
      fail
    )
    const entry: Fly = [patch, q]
    return (inFlight.add(entry), true)
  }

  const flushState = (state: AppState): boolean => {
    const { patch, removedAnnotationWorktrees, leftOk } = buildPatch(state, true)
    return Object.keys(patch).length ? send(patch, removedAnnotationWorktrees) && leftOk : leftOk
  }

  if (options?.initialState) {
    const init = options.initialState
    lastSeen = overlayFields(init)
    const [openFiles, strandedEditorDrafts, browserPagesByWorkspace] = options.initialSlice ?? [
      init.openFiles,
      init.strandedEditorDrafts,
      init.browserPagesByWorkspace
    ]
    buildPatch({ ...init, openFiles, strandedEditorDrafts, browserPagesByWorkspace })
    flushedDraftFields = draftFields(init)
    flushedBrowserFields = browserFields(init)
    flushedSelectionFields = selectionFields(init)
  }
  const sets = [endedDrafts, startedDrafts, failedRemovals] as const
  options?.initialDraftChanges?.forEach((set, i) => set?.forEach((k) => sets[i]!.add(k)))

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

  const hasPending = () => !!(pendingState || failedRemovals.size || endedDrafts.size)
  const hasUnsentChanges = (s: AppState): boolean =>
    hasPending() ||
    !initializedSent ||
    !!options?.leftTexts?.size ||
    !shallow(flushedDraftFields, draftFields(s)) ||
    !shallow(flushedBrowserFields, browserFields(s)) ||
    !shallow(flushedSelectionFields, selectionFields(s))

  const flush = async (state: AppState): Promise<boolean> => {
    let ok = true
    if (hasUnsentChanges(state)) {
      noteDraftChanges(state)
      lastSeen = overlayFields(state)
      ok = flushState(state)
    }
    return ok && !(await Promise.all([...inFlight].map((i) => i[1]))).includes(false)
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
        groupsBefore &&
        state.groupsByWorktree !== groupsBefore &&
        pendingState.groupsByWorktree === groupsBefore &&
        changedRecordKeys(groupsBefore, state.groupsByWorktree).some(
          (key) => !state.groupsByWorktree[key]
        )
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
    hasUnconfirmedChanges: () => hasPending() || !!inFlight.size || !flushedDraftFields,
    pendingDiscards: (): [Set<string>, Set<string>] | null => {
      const [ended, rem] = [new Set(endedDrafts), new Set(failedRemovals)]
      inFlight.forEach(([p]) => {
        p.draftsEnded?.forEach((k) => !sentDrafts.has(k) && ended.add(k))
        p.draftsRemove?.forEach((k) => !p.draftsSet?.[k] && !sentDrafts.has(k) && rem.add(k))
      })
      return ended.size || rem.size ? [ended, rem] : null
    },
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
