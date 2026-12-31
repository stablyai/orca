// Incrementally push desktop-only view content (local webview pages, unsaved editor drafts, shown tabs) for a
// frozen pure-client paired server to main's separate desktop overlay store, debounced per tab.

import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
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
import { heldDraftEntries, unsavedTextOfTab } from './held-draft-entries'
import {
  ensureRecoveringTexts,
  forgetRecoveringTexts,
  heldRecoveryEnvs,
  recoveringTexts
} from './server-layout-stream-policy'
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

const draftOrderByEnv = new Map<string, { keys: Map<string, [number, number]> }>()
let unsubOrder: (() => void) | null = null
const dropOrder = (id: string) =>
  void (
    draftOrderByEnv.delete(id) &&
    !draftOrderByEnv.size &&
    (unsubOrder?.(), (unsubOrder = null))
  )
type DraftOp = [{ keys: Map<string, [number, number]> }, Map<string, number>]
type P = PureClientDesktopOverlayPatch
type RS = ReadonlySet<string>
type S = AppState
type Sl = readonly [OpenFile[], S['strandedEditorDrafts'], S['browserPagesByWorkspace']]
export type PureClientDesktopOverlaySyncOptions = {
  readonly leftTexts?: UnsentLeftTexts
  readonly afterBackendLoss?: boolean
  readonly ownedRecovery?: boolean
  readonly debounceMs?: number
  readonly initialState?: AppState
  readonly initialSlice?: Sl
  readonly initialDraftChanges?: readonly [RS, RS, RS?]
  readonly readState?: () => AppState | null
  readonly readStateForUnload?: () => AppState | null
  readonly lookupTabFiles?: (s: Pick<S, 'openFiles'>, k: string) => readonly OpenFile[] | null
  readonly onFlushed?: (state: AppState) => void
  readonly sendPatch?: (environmentId: string, patch: PureClientDesktopOverlayPatch) => unknown
}
const INVALIDATED_META = { sessionProfileId: '\0', sessionPartition: '\0' }
const draftPresenceChanged = (a: AppState['editorDrafts'], b: AppState['editorDrafts']) =>
  changedRecordKeys(a, b).some((k) => (a[k] !== undefined) !== (b[k] !== undefined))

/** An edit saved or discarded within the delay: main must hear of it, or a moved text fills that file. */
function endsUnsentEdit(pending: AppState, state: AppState): boolean {
  if (state.openFiles === pending.openFiles) {
    const [a, b] = [pending.editorDrafts, state.editorDrafts]
    return a !== b && changedRecordKeys(a, b).some((k) => a[k] !== undefined && b[k] === undefined)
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
  sync: (state: AppState, force?: boolean, changed?: readonly OpenFile[]) => void
  /** False when a text did not reach main; the next flush sends it again. */
  flush: (state: AppState) => Promise<boolean>
  hasPendingWork: () => boolean
  markClean: (state: AppState, mask?: number) => void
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
  const retryDrafts = new Map<string, PureClientDraft>()
  const endedDrafts = new Set<string>()
  const failedRemovals = new Set<string>()
  const startedDrafts = new Set<string>()
  const workspacesGone = new Set<string>()
  const inFlight = new Set<[P, Promise<boolean>]>()
  const sentPages = new Map<string, TrackedPages>()
  const sentMeta = new Map<string, PureClientDesktopBrowserTabMeta>()
  const sentAnnotations = new Map<string, TrackedAnnotations>()
  const sentSelection = new Map<string, PureClientTabSelection>()

  const [env, rec] = [environmentId, options?.ownedRecovery]
  const getLeft = () =>
    options?.leftTexts ?? (rec && !heldRecoveryEnvs.has(env) ? recoveringTexts.get(env) : undefined)
  const dropRec = (k: string) => {
    const r = rec ? recoveringTexts.get(env) : undefined
    void (r?.delete(k) && !r.size && !heldRecoveryEnvs.has(env) && forgetRecoveringTexts(env))
  }
  const okOp = (op: DraftOp | null, k: string) =>
    Boolean(op && draftOrderByEnv.get(env) === op[0] && op[0].keys.get(k)?.[0] === op[1].get(k))
  const beginOp = (p: P): DraftOp | null => {
    const bump = new Set([...Object.keys(p.draftsSet ?? {}), ...(p.draftsEnded ?? [])])
    p.draftsEnded?.forEach((k) => (getLeft()?.delete(k), dropRec(k)))
    const all = new Set([...bump, ...(p.draftsRemove ?? [])])
    if (!all.size) {
      return null
    }
    const ep = draftOrderByEnv.get(env) ?? draftOrderByEnv.set(env, { keys: new Map() }).get(env)!
    unsubOrder ??= onPureClientPartitionUnfrozen(dropOrder)
    const [tokens, seq] = [new Map<string, number>(), bump.size ? ++sends : 0]
    all.forEach((k) => {
      const r = ep.keys.get(k) ?? [0, 0]
      ep.keys.set(k, [(r[0] = bump.has(k) ? seq : r[0]), ++r[1]])
      tokens.set(k, r[0])
    })
    return [ep, tokens]
  }
  const finishOp = (op: DraftOp | null) => {
    op?.[1].forEach((_, k) => {
      const r = op[0].keys.get(k)
      void (r && --r[1] <= 0 && op[0].keys.delete(k))
    })
    void (op && draftOrderByEnv.get(env) === op[0] && !op[0].keys.size && dropOrder(env))
  }
  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const failDrafts = (p: P, op: DraftOp | null, live: typeof lastSeen) => {
    let left = getLeft()
    let heldFb: ReadonlyMap<string, PureClientDraft> | undefined
    const isE = (x: { runtimeEnvironmentId?: string | null }) => x.runtimeEnvironmentId === env
    for (const [k, file] of Object.entries(p.draftsSet ?? {})) {
      if (!okOp(op, k)) {
        continue
      }
      void (sentDrafts.delete(k), retryDrafts.set(k, file))
      if ((left || rec) && live) {
        const fs = options?.lookupTabFiles?.(live, k)
        const sds = live.strandedEditorDrafts[file.worktreeId]
        const hasS = sds?.some((x) => isE(x) && x.filePath === file.filePath)
        const hasT = fs?.some((x) => isE(x) && unsavedTextOfTab(live, x) !== undefined)
        const held = fs ? !!(hasS || hasT) : (heldFb ??= heldDraftEntries(live, env).drafts).has(k)
        if (!held) {
          left ??= rec ? ensureRecoveringTexts(env) : undefined
          left?.set(k, { file, sent: op?.[1].get(k) ?? 0 })
        }
      }
    }
    for (const k of p.draftsRemove ?? []) {
      void (!p.draftsSet?.[k] && okOp(op, k) && !sentDrafts.has(k) && failedRemovals.add(k))
    }
    for (const k of p.draftsEnded ?? []) {
      void (okOp(op, k) && (left?.delete(k), dropRec(k), !sentDrafts.has(k) && endedDrafts.add(k)))
    }
  }

  /** Only the patch's texts and annotations go out again with the next flush. */
  const resendAfterFailure = (
    patch: PureClientDesktopOverlayPatch,
    removedAnnotationWorktrees: ReadonlyMap<string, string>,
    op: DraftOp | null
  ): void => {
    const live = options?.readState?.() ?? lastSeen
    failDrafts(patch, op, live)
    for (const [pageId, entry] of Object.entries(patch.browserAnnotationsSet ?? {})) {
      if (sentAnnotations.get(pageId)?.ref === entry.annotations) {
        if (getLeft()) {
          sentAnnotations.delete(pageId)
          continue
        }
        // Keep worktreeId so workspace departure still marks workspacesGone before retry.
        sentAnnotations.set(pageId, { ref: null, worktreeId: entry.worktreeId })
      }
    }
    for (const pageId of getLeft() ? [] : (patch.browserAnnotationsRemove ?? [])) {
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
    const p = patch
    const bp = [...Object.keys(p.browserPagesSet ?? {}), ...(p.browserPagesRemove ?? [])]
    const bm = [...Object.keys(p.browserTabMetaSet ?? {}), ...(p.browserTabMetaRemove ?? [])]
    const e0 = { handlesRef: {}, annotationsRef: {} }
    bp.forEach((k) => sentPages.set(k, { pagesRef: sentPages.get(k)?.pagesRef ?? [], ...e0 }))
    bm.forEach((k) => sentMeta.set(k, INVALIDATED_META))
    Object.keys(p.tabSelectionSet ?? {}).forEach((k) => sentSelection.delete(k))
    const hasBr = bp.length || bm.length || p.browserAnnotationsSet || p.browserAnnotationsRemove
    void (hasBr && (flushedBrowserFields = null))
    void (p.tabSelectionSet && (flushedSelectionFields = null))
  }

  const buildDrafts = (s: S, lost: boolean, hadPending: boolean, ch?: readonly OpenFile[]) => {
    const [d, pD, lookup] = [draftFields(s), flushedDraftFields, options?.lookupTabFiles]
    const debt = !!(failedRemovals.size || endedDrafts.size)
    flushedDraftFields = d
    if (initializedSent && !debt && !retryDrafts.size && shallow(pD, d)) {
      return (endedDrafts.clear(), {})
    }
    const rFs = [...retryDrafts.keys()].map((k) => lookup?.(s, k))
    const sf = pD?.openFiles === d.openFiles && pD.strandedEditorDrafts === d.strandedEditorDrafts
    const fOk = initializedSent && !debt && !hadPending && sf && rFs.every((fs) => fs?.length === 1)
    const fList =
      fOk && (ch?.length || (retryDrafts.size && pD?.editorDrafts === d.editorDrafts))
        ? [...new Set([...(ch ?? []), ...rFs.map((fs) => fs![0]!)])]
        : undefined
    const uniq = lookup ? (k: string) => lookup(s, k)?.length === 1 : undefined
    const clean = (k: string) => !initializedSent && !lost && hadTextOf(env, k)
    const fast = fList ? ([fList, retryDrafts, uniq] as const) : undefined
    let dp = diffDraftOverlayEntries(s, env, sentDrafts, clean, endedDrafts, startedDrafts, fast)
    retryDrafts.clear()
    if (failedRemovals.size) {
      const rm = dp.draftsRemove ?? []
      const extra = [...failedRemovals].filter((k) => !sentDrafts.has(k) && !rm.includes(k))
      failedRemovals.clear()
      void (extra.length && (dp = { ...dp, draftsRemove: [...rm, ...extra] }))
    }
    return (endedDrafts.clear(), dp)
  }

  const buildPatch = (state: AppState, flushLeft = false, changed?: readonly OpenFile[]) => {
    const hadPending = pendingState !== null
    clearTimer()
    pendingState = null
    let leftOk = true
    const left = flushLeft ? getLeft() : undefined
    if (left?.size) {
      const draftsSet = Object.fromEntries(
        [...left].map(([key, { file }]) => [key, { ...file, startedHere: true as const }])
      )
      left.clear()
      void (left === recoveringTexts.get(env) && forgetRecoveringTexts(env))
      leftOk = send({ draftsSet }) && leftOk
      leftOk = send({ draftsRemove: Object.keys(draftsSet) }) && leftOk
    }
    const lost = Boolean(options?.afterBackendLoss || (rec && heldRecoveryEnvs.has(env)))
    if (lost && !initializedSent) {
      heldDraftEntries(state, environmentId).drafts.forEach((_, key) => startedDrafts.add(key))
    }
    const draftPatch = buildDrafts(state, lost, hadPending, changed)
    const removedAnnotationWorktrees = new Map<string, string>()
    const browser = browserFields(state)
    const browserChanged = !initializedSent || !shallow(flushedBrowserFields, browser)
    flushedBrowserFields = browser
    const browserPatch = browserChanged
      ? diffBrowserOverlayEntries(state, environmentId, sentPages, sentMeta, sentAnnotations, {
          isInitialSync: !initializedSent && !lost,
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
    options?.onFlushed?.(state)
    return { patch, removedAnnotationWorktrees, leftOk }
  }

  const send = (patch: P, rem: ReadonlyMap<string, string> = new Map()): boolean => {
    const op = beginOp(patch)
    const fin = (v: boolean) => (inFlight.delete(entry), finishOp(op), v)
    const fail = () => (resendAfterFailure(patch, rem, op), fin(false))
    const ok = () => {
      Object.keys(patch.draftsSet ?? {}).forEach(
        (k) => void (okOp(op, k) && (getLeft()?.delete(k), dropRec(k)))
      )
      return fin(true)
    }
    let res: unknown
    try {
      res = sendPatch(environmentId, patch)
    } catch {
      return (resendAfterFailure(patch, rem, op), finishOp(op), false)
    }
    const done = Promise.resolve(res).then((v) => (v === false ? fail() : ok()), fail)
    const entry: [P, Promise<boolean>] = [patch, done]
    return (inFlight.add(entry), true)
  }

  const flushState = (state: AppState, changed?: readonly OpenFile[]): boolean => {
    const { patch, removedAnnotationWorktrees, leftOk } = buildPatch(state, true, changed)
    return Object.keys(patch).length ? send(patch, removedAnnotationWorktrees) && leftOk : leftOk
  }
  const markClean = (s: AppState, m = 7): void => (
    void (m === 7 && (lastSeen = overlayFields(s))),
    void (m & 1 && flushedDraftFields && (flushedDraftFields = draftFields(s))),
    void (m & 2 && flushedSelectionFields && (flushedSelectionFields = selectionFields(s))),
    void (m & 4 && flushedBrowserFields && (flushedBrowserFields = browserFields(s)))
  )
  if (options?.initialState) {
    const [i, sl] = [options.initialState, options.initialSlice]
    const openFiles = sl ? sl[0] : i.openFiles
    buildPatch(
      sl ? { ...i, openFiles, strandedEditorDrafts: sl[1], browserPagesByWorkspace: sl[2] } : i
    )
    markClean(i)
  }
  const sets = [endedDrafts, startedDrafts, failedRemovals] as const
  options?.initialDraftChanges?.forEach((set, i) => set?.forEach((k) => sets[i]!.add(k)))

  /** At every change, not at the send: a tab closed right after Save or Don't Save is gone by then, and a missing workspace can be back. */
  const noteDraftChanges = (state: AppState, changed?: readonly OpenFile[]): void => {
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
      (state.openFiles !== lastSeen.openFiles ||
        (state.editorDrafts !== lastSeen.editorDrafts &&
          draftPresenceChanged(lastSeen.editorDrafts, state.editorDrafts)))
    ) {
      const openFiles = state.openFiles === lastSeen.openFiles && changed ? [...changed] : null
      trackDraftChanges(
        openFiles ?? lastSeen.openFiles,
        lastSeen.editorDrafts,
        openFiles ? { ...state, openFiles } : state,
        environmentId,
        endedDrafts,
        startedDrafts
      )
    }
  }

  const ds = [retryDrafts, failedRemovals, endedDrafts, workspacesGone]
  const hasDirty = () =>
    Boolean(pendingState || !initializedSent || getLeft()?.size || ds.some((s) => s.size))
  const hasPendingWork = () =>
    hasDirty() ||
    !!inFlight.size ||
    !(flushedDraftFields && flushedBrowserFields && flushedSelectionFields)

  const flush = async (state: AppState): Promise<boolean> => {
    let ok = true
    if (
      hasDirty() ||
      !shallow(flushedDraftFields, draftFields(state)) ||
      !shallow(flushedBrowserFields, browserFields(state)) ||
      !shallow(flushedSelectionFields, selectionFields(state))
    ) {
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
    sync: (state, force = false, changed) => {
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
      noteDraftChanges(state, changed)
      lastSeen = overlayFields(state)
      // A window that closes with its last tab must have told main before.
      if (force || debounceMs <= 0 || endedDrafts.size > 0) {
        flushState(state, changed)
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
    hasPendingWork,
    markClean,
    pendingDiscards: (): [Set<string>, Set<string>] | null => {
      const [ended, rem] = [new Set(endedDrafts), new Set(failedRemovals)]
      for (const [p] of inFlight) {
        p.draftsEnded?.forEach((k) => !sentDrafts.has(k) && ended.add(k))
        p.draftsRemove?.forEach((k) => !p.draftsSet?.[k] && !sentDrafts.has(k) && rem.add(k))
      }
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
