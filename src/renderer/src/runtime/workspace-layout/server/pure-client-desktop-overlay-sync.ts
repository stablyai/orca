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
import { heldDraftEntries } from './held-draft-entries'
import {
  ensureRecoveringTexts,
  forgetRecoveringTexts,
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

type EnvOrder = { retired: boolean; keys: Map<string, [number, number]> }
type DraftOp = { readonly epoch: EnvOrder; readonly tokens: Map<string, number> }
const draftOrderByEnv = new Map<string, EnvOrder>()
let unsubOrder: (() => void) | null = null
const detachOrder = () => void (!draftOrderByEnv.size && (unsubOrder?.(), (unsubOrder = null)))
const dropRec = (id: string, k: string, rec?: boolean) => {
  const r = rec ? recoveringTexts.get(id) : undefined
  void (r?.delete(k) && !r.size && forgetRecoveringTexts(id))
}
const beginDraftOp = (id: string, p: P, left?: UnsentLeftTexts, rec?: boolean): DraftOp | null => {
  const [end, setKeys] = [p.draftsEnded ?? [], Object.keys(p.draftsSet ?? {})]
  const bumped = new Set([...setKeys, ...end])
  const all = new Set([...bumped, ...(p.draftsRemove ?? [])])
  end.forEach((k) => (left?.delete(k), dropRec(id, k, rec)))
  if (!all.size) {
    return null
  }
  const ep = draftOrderByEnv.get(id) ?? { retired: false, keys: new Map() }
  draftOrderByEnv.set(id, ep)
  unsubOrder ??= onPureClientPartitionUnfrozen((e) => {
    const o = draftOrderByEnv.get(e)
    void (o && ((o.retired = true), draftOrderByEnv.delete(e), detachOrder()))
  })
  const [tokens, seq] = [new Map<string, number>(), bumped.size ? ++sends : 0]
  all.forEach((k) => {
    const r = ep.keys.get(k) ?? [0, 0]
    ep.keys.set(k, [(r[0] = bumped.has(k) ? seq : r[0]), ++r[1]])
    tokens.set(k, r[0])
  })
  return { epoch: ep, tokens }
}
const isCurrentOp = (op: DraftOp | null, k: string) =>
  Boolean(op && !op.epoch.retired && op.epoch.keys.get(k)?.[0] === op.tokens.get(k))
const finishDraftOp = (id: string, op: DraftOp | null) => {
  op?.tokens.forEach((_, k) => {
    const r = op.epoch.keys.get(k)
    void (r && --r[1] <= 0 && op.epoch.keys.delete(k))
  })
  if (op && !op.epoch.retired && !op.epoch.keys.size && draftOrderByEnv.get(id) === op.epoch) {
    draftOrderByEnv.delete(id)
    detachOrder()
  }
}

type P = PureClientDesktopOverlayPatch
type RS = ReadonlySet<string>
type Fly = [P, Promise<boolean>]
type S = AppState
type ColdSlice = readonly [OpenFile[], S['strandedEditorDrafts'], S['browserPagesByWorkspace']]
export type PureClientDesktopOverlaySyncOptions = {
  readonly leftTexts?: UnsentLeftTexts
  readonly afterBackendLoss?: boolean
  readonly ownedRecovery?: boolean
  readonly debounceMs?: number
  readonly initialState?: AppState
  readonly initialSlice?: ColdSlice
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
  sync: (state: AppState, force?: boolean, changed?: readonly OpenFile[]) => void
  /** False when a text did not reach main; the next flush sends it again. */
  flush: (state: AppState) => Promise<boolean>
  hasPendingWork: () => boolean
  markClean: (state: AppState) => void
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

  /** Only the patch's texts and annotations go out again with the next flush. */
  const resendAfterFailure = (
    patch: PureClientDesktopOverlayPatch,
    removedAnnotationWorktrees: ReadonlyMap<string, string>,
    op: DraftOp | null,
    sendLeft?: UnsentLeftTexts
  ): void => {
    let left = options?.leftTexts ?? sendLeft
    const [live, rec] = [options?.readState?.() ?? lastSeen, options?.ownedRecovery]
    const held = (left || rec) && live ? heldDraftEntries(live, environmentId).drafts : null
    for (const [tabKey, file] of Object.entries(patch.draftsSet ?? {})) {
      if (!isCurrentOp(op, tabKey)) {
        continue
      }
      sentDrafts.delete(tabKey)
      // Failures can arrive out of order; only the current generation's text stays.
      if (held && !held.has(tabKey)) {
        left ??= rec ? ensureRecoveringTexts(environmentId) : undefined
        left?.set(tabKey, { file, sent: op?.tokens.get(tabKey) ?? 0 })
      }
    }
    patch.draftsRemove?.forEach(
      (k) =>
        !patch.draftsSet?.[k] && isCurrentOp(op, k) && !sentDrafts.has(k) && failedRemovals.add(k)
    )
    patch.draftsEnded?.forEach((k) => {
      if (isCurrentOp(op, k)) {
        left?.delete(k)
        dropRec(environmentId, k, rec)
        void (!sentDrafts.has(k) && endedDrafts.add(k))
      }
    })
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
    const ks = (o?: object, a?: readonly string[]) => [...Object.keys(o ?? {}), ...(a ?? [])]
    const empty = { handlesRef: {}, annotationsRef: {} }
    ks(patch.browserPagesSet, patch.browserPagesRemove).forEach((k) =>
      sentPages.set(k, { pagesRef: sentPages.get(k)?.pagesRef ?? [], ...empty })
    )
    ks(patch.browserTabMetaSet, patch.browserTabMetaRemove).forEach((k) =>
      sentMeta.set(k, INVALIDATED_META)
    )
    Object.keys(patch.tabSelectionSet ?? {}).forEach((k) => sentSelection.delete(k))
    flushedDraftFields = flushedBrowserFields = flushedSelectionFields = null
  }

  const buildPatch = (state: AppState, flushLeft = false, changed?: readonly OpenFile[]) => {
    const hadPending = pendingState !== null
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
    const lost = () =>
      Boolean(
        options?.afterBackendLoss || (options?.ownedRecovery && recoveringTexts.has(environmentId))
      )
    if (lost() && !initializedSent) {
      heldDraftEntries(state, environmentId).drafts.forEach((_, key) => startedDrafts.add(key))
    }
    const [drafts, pD] = [draftFields(state), flushedDraftFields]
    const debt = !!(failedRemovals.size || endedDrafts.size)
    const draftsChanged = !initializedSent || debt || !shallow(pD, drafts)
    flushedDraftFields = drafts
    const sameF =
      pD?.openFiles === state.openFiles && pD.strandedEditorDrafts === state.strandedEditorDrafts
    const fast = initializedSent && !debt && !hadPending && sameF ? changed : undefined
    const clean = (k: string) => !initializedSent && !lost() && hadTextOf(environmentId, k)
    let draftPatch = draftsChanged
      ? diffDraftOverlayEntries(
          state,
          environmentId,
          sentDrafts,
          clean,
          endedDrafts,
          startedDrafts,
          fast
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
          isInitialSync: !initializedSent && !lost(),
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
    const [sendLeft, rec] = [options?.leftTexts, options?.ownedRecovery]
    const op = beginDraftOp(environmentId, patch, sendLeft, rec)
    const fin = (v: boolean) => (inFlight.delete(entry), finishDraftOp(environmentId, op), v)
    const fail = () => (resendAfterFailure(patch, rem, op, sendLeft), fin(false))
    const ok = () => {
      const l = options?.leftTexts ?? sendLeft
      Object.keys(patch.draftsSet ?? {}).forEach(
        (k) => void (isCurrentOp(op, k) && (l?.delete(k), dropRec(environmentId, k, rec)))
      )
      return fin(true)
    }
    let res: unknown
    try {
      res = sendPatch(environmentId, patch)
    } catch {
      return (resendAfterFailure(patch, rem, op, sendLeft), finishDraftOp(environmentId, op), false)
    }
    const entry: Fly = [
      patch,
      Promise.resolve(res).then((v) => (v === false ? fail() : ok()), fail)
    ]
    return (inFlight.add(entry), true)
  }

  const flushState = (state: AppState, changed?: readonly OpenFile[]): boolean => {
    const { patch, removedAnnotationWorktrees, leftOk } = buildPatch(state, true, changed)
    return Object.keys(patch).length ? send(patch, removedAnnotationWorktrees) && leftOk : leftOk
  }
  const markClean = (s: AppState): void => {
    lastSeen = overlayFields(s)
    flushedDraftFields = draftFields(s)
    flushedBrowserFields = browserFields(s)
    flushedSelectionFields = selectionFields(s)
  }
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

  const hasDebt = () =>
    Boolean(pendingState || failedRemovals.size || endedDrafts.size || workspacesGone.size)
  const hasDirty = () => hasDebt() || !initializedSent || Boolean(options?.leftTexts?.size)
  const hasPendingWork = () => hasDirty() || Boolean(inFlight.size) || !flushedDraftFields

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
