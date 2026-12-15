import { editorSaveResourceKey } from './editor-buffer-identity'
import type { StateCreator } from 'zustand'
import {
  editorBufferMirrorMismatch,
  isOrderOnlyEditorBufferWrite,
  type EditorBufferState
} from './editor-buffer-record'
import {
  editorBufferIdOfView,
  editorBufferViewIndexMismatch,
  type EditorBufferViewIndex
} from './editor-buffer-views'
import {
  editorBufferIdForFile,
  editorBufferRouteInputsChanged,
  mergeEditorBufferRouteState,
  type EditorBufferRouteState
} from './editor-buffer-identity-cache'
import { reconcileEditorBufferRecords } from './editor-buffer-reconcile'
import { reconciledEditorBufferState, showEditorBufferView } from './editor-buffer-reconcile-write'
import { isEditorBufferRejoinDue, mayRejoinAfterDraftWrite } from './editor-buffer-rejoin'
import {
  carryEditorFileAliases,
  indexEditorFileAlias,
  rememberEditorFileAliases,
  usesLocalMacFileIdentity,
  type EditorFileAliasIndex
} from '../opening/local-editor-file-alias'

type EditorBufferStoreState = EditorBufferState & EditorBufferRouteState

const NO_DRAFTS: Record<string, string> = {}
const NO_DETACHMENTS = {}
const NO_KEPT = {}

function isEmptyRecord(record: Readonly<Record<string, unknown>> | undefined): boolean {
  if (!record) {
    return true
  }
  for (const key in record) {
    if (Object.hasOwn(record, key)) {
      return false
    }
  }
  return true
}

function canSkipEditorBufferReconcile<TState extends EditorBufferStoreState>(
  state: TState,
  write: TState | Partial<TState>
): boolean {
  const openFiles = write.openFiles ?? state.openFiles
  const records = write.editorBuffers ?? state.editorBuffers
  const detachments = write.editorBufferDetached ?? state.editorBufferDetached
  const kept = write.editorBufferKept ?? state.editorBufferKept
  if (
    openFiles !== state.openFiles ||
    (records !== state.editorBuffers &&
      !isOrderOnlyEditorBufferWrite(state.editorBuffers, records)) ||
    detachments !== state.editorBufferDetached ||
    kept !== state.editorBufferKept
  ) {
    return false
  }
  if (
    openFiles.length === 0 &&
    isEmptyRecord(records) &&
    isEmptyRecord(detachments) &&
    isEmptyRecord(kept) &&
    !Object.hasOwn(write, 'editorBufferIdentityRevision')
  ) {
    return true
  }
  return !editorBufferRouteInputsChanged(state, write)
}

/** Reconcile views/records atomically with openFiles identity/membership; same-file views join by identity rules and unreferenced records retire. Write fields via writeEditorBuffer; checkInvariant rejects mirror drift. */
function reconcileEditorBuffers<TState extends EditorBufferStoreState>(
  state: TState,
  requested: TState | Partial<TState>,
  checkInvariant: boolean,
  scheduleRejoin: () => void,
  replace?: boolean
): TState | Partial<TState> {
  const keepRequest = requested.editorBufferKeepRequest
  let write = requested
  if (Object.hasOwn(write, 'editorBufferKeepRequest')) {
    write = { ...write }
    delete write.editorBufferKeepRequest
  }
  const openFiles = write.openFiles ?? state.openFiles
  const records = write.editorBuffers ?? state.editorBuffers
  const drafts = write.editorDrafts ?? state.editorDrafts
  const detachments = write.editorBufferDetached ?? state.editorBufferDetached
  const kept = write.editorBufferKept ?? state.editorBufferKept
  if (canSkipEditorBufferReconcile(state, write)) {
    // Why only drafts: this runs per keystroke, and nothing else about the views changed.
    if (checkInvariant && drafts !== state.editorDrafts) {
      assertEditorBufferDraftsAgree(
        replace
          ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace writes already supply a complete state.
            (write as TState)
          : {
              editorBufferIdOf: Object.prototype.propertyIsEnumerable.call(
                write,
                'editorBufferIdOf'
              )
                ? write.editorBufferIdOf!
                : state.editorBufferIdOf,
              editorBufferViews: Object.prototype.propertyIsEnumerable.call(
                write,
                'editorBufferViews'
              )
                ? write.editorBufferViews!
                : state.editorBufferViews
            },
        drafts
      )
    }
    // Why: clearing a draft can make a detached side clean, which rejoins it.
    if (
      drafts !== state.editorDrafts &&
      mayRejoinAfterDraftWrite(state, detachments, state.editorDrafts, drafts) &&
      isEditorBufferRejoinDue({
        openFiles,
        editorBuffers: records,
        editorDrafts: drafts ?? NO_DRAFTS,
        editorBufferIdOf: state.editorBufferIdOf,
        editorBufferViews: state.editorBufferViews,
        editorBufferDetached: detachments ?? NO_DETACHMENTS,
        editorBufferKept: kept ?? NO_KEPT
      })
    ) {
      scheduleRejoin()
    }
    return write
  }
  const routeState: EditorBufferRouteState = replace
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace writes already supply a complete state.
      (write as TState)
    : mergeEditorBufferRouteState(state, write)
  const input = {
    openFiles,
    editorBuffers: records,
    editorDrafts: drafts ?? NO_DRAFTS,
    editorBufferIdOf: write.editorBufferIdOf ?? state.editorBufferIdOf,
    editorBufferViews: write.editorBufferViews ?? state.editorBufferViews,
    editorBufferDetached: detachments ?? NO_DETACHMENTS,
    editorBufferKept: kept ?? NO_KEPT
  }
  // Rejoin only on identity passes: clean-then-clear-draft settlement must not adopt another draft between steps.
  const rejoin = Object.hasOwn(write, 'editorBufferIdentityRevision')
  const aliases: EditorFileAliasIndex | undefined =
    openFiles !== state.openFiles && usesLocalMacFileIdentity() ? new Map() : undefined
  const result = reconcileEditorBufferRecords(
    input,
    (file) => {
      if (aliases) {
        indexEditorFileAlias(aliases, file)
      }
      return editorBufferIdForFile(file, routeState)
    },
    keepRequest && {
      ...keepRequest,
      drafts: state.editorDrafts ?? NO_DRAFTS,
      resourceKeys: new Map(
        state.openFiles.map((file) => [file.id, editorSaveResourceKey(file, state)])
      )
    },
    rejoin
  )
  const changed: Partial<EditorBufferState> = {}
  const mirrors = result.viewMirrors
  if (mirrors.size > 0) {
    changed.openFiles = openFiles.map((file) => showEditorBufferView(file, mirrors.get(file.id)))
  }
  const baseOpenFiles = changed.openFiles ?? openFiles
  const next = reconciledEditorBufferState(result, baseOpenFiles, state)
  if (next.openFiles !== baseOpenFiles) {
    changed.openFiles = next.openFiles
  }
  if (aliases) {
    rememberEditorFileAliases(changed.openFiles ?? openFiles, aliases)
  } else if (changed.openFiles && usesLocalMacFileIdentity()) {
    // Buffer mirrors only change draft/disk state; their file paths and owners still use the same index.
    carryEditorFileAliases(openFiles, changed.openFiles)
  }
  if (!rejoin && isEditorBufferRejoinDue(next)) {
    scheduleRejoin()
  }
  if (checkInvariant) {
    assertEditorBufferInvariant(next)
  }
  if (next.editorBuffers !== state.editorBuffers) {
    changed.editorBuffers = next.editorBuffers
  }
  if (next.editorDrafts !== input.editorDrafts) {
    changed.editorDrafts = next.editorDrafts
  }
  if (next.editorBufferIdOf !== state.editorBufferIdOf) {
    changed.editorBufferIdOf = next.editorBufferIdOf
  }
  if (next.editorBufferViews !== state.editorBufferViews) {
    changed.editorBufferViews = next.editorBufferViews
  }
  if (next.editorBufferDetached !== input.editorBufferDetached) {
    changed.editorBufferDetached = next.editorBufferDetached
  }
  if (next.editorBufferKept !== input.editorBufferKept) {
    changed.editorBufferKept = next.editorBufferKept
  }
  if (Object.keys(changed).length === 0) {
    return write
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every key in `changed` is an EditorBufferState field TState extends, holding that field's type.
  return { ...write, ...(changed as Partial<TState>) }
}

/** Every view of a shared record holds the same `editorDrafts` entry. */
export function assertEditorBufferDraftsAgree(
  index: EditorBufferViewIndex,
  drafts: Readonly<Record<string, string>> | undefined
): void {
  for (const viewIds of Object.values(index.editorBufferViews)) {
    const [first, ...rest] = viewIds
    const differing = rest.find((id) => !Object.is(drafts?.[first], drafts?.[id]))
    if (differing !== undefined) {
      throw new Error(`Editor draft of ${differing} differs from another view of its record`)
    }
  }
}

/** Require index/tab agreement, no orphan records, and identical mirror fields/draft entries for every shared view. */
export function assertEditorBufferRecordsMatchViews(state: EditorBufferState): void {
  const recordIds = new Set(state.openFiles.map((file) => editorBufferIdOfView(state, file.id)))
  const keys = Object.keys(state.editorBuffers)
  if (keys.length !== recordIds.size || keys.some((id) => !recordIds.has(id))) {
    throw new Error('Editor buffer records are not keyed by the open editor tabs')
  }
  for (const file of state.openFiles) {
    const record = state.editorBuffers[editorBufferIdOfView(state, file.id)]
    const field = editorBufferMirrorMismatch(file, record)
    if (field !== null) {
      throw new Error(`Editor buffer mirror "${field}" of ${file.id} differs from its record`)
    }
  }
  assertEditorBufferDraftsAgree(state, state.editorDrafts)
}

/** The index matches the open tabs, and the records match the index. */
export function assertEditorBufferInvariant(state: EditorBufferState): void {
  const indexMismatch = editorBufferViewIndexMismatch(state, state.openFiles)
  if (indexMismatch !== null) {
    throw new Error(indexMismatch)
  }
  assertEditorBufferRecordsMatchViews(state)
}

export function withEditorBufferRecords<TState extends EditorBufferStoreState>(
  createState: StateCreator<TState, [], []>,
  checkInvariant: boolean = import.meta.env.DEV
): StateCreator<TState, [], []> {
  return (set, get, api) => {
    let rejoinQueued = false
    const scheduleRejoin = (): void => {
      if (rejoinQueued) {
        return
      }
      rejoinQueued = true
      queueMicrotask(() => {
        rejoinQueued = false
        const bump: Partial<EditorBufferStoreState> = {
          editorBufferIdentityRevision: (api.getState().editorBufferIdentityRevision ?? 0) + 1
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: editorBufferIdentityRevision is an EditorBufferRouteState field TState extends.
        api.setState(bump as Partial<TState>)
      })
    }
    const wrap = (write: typeof set): typeof set => {
      const wrapped = (
        partial: TState | Partial<TState> | ((state: TState) => TState | Partial<TState>),
        replace?: boolean
      ): void => {
        if (typeof partial !== 'function' && !Object.hasOwn(partial, 'editorBufferKeepRequest')) {
          const state = get()
          if (
            (partial.editorDrafts ?? state.editorDrafts) === state.editorDrafts &&
            canSkipEditorBufferReconcile(state, partial)
          ) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards the caller's own partial/replace pair unchanged.
            ;(write as (next: TState | Partial<TState>, replace?: boolean) => void)(
              partial,
              replace
            )
            return
          }
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards the caller's own partial/replace pair; with replace=true the updater still yields a full state.
        ;(write as (next: (state: TState) => TState | Partial<TState>, replace?: boolean) => void)(
          (state) =>
            reconcileEditorBuffers(
              state,
              typeof partial === 'function' ? partial(state) : partial,
              checkInvariant,
              scheduleRejoin,
              replace
            ),
          replace
        )
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one implementation serves both zustand setState overloads.
      return wrapped as typeof set
    }
    api.setState = wrap(api.setState)
    return createState(wrap(set), get, api)
  }
}
