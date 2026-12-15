import type { OpenFile } from '../types/open-file'
import {
  editorBufferIdOfView,
  editorBufferViewIds,
  type EditorBufferDetachments,
  type EditorBufferViewIndex
} from './editor-buffer-views'
import type { EditorBufferKeepRequest, EditorBufferKeptRecords } from './editor-buffer-kept'

let editorDiskOrderCounter = 0

/** Strictly increasing renderer-wide ticket ordering reads, saves and invalidations per live record. */
export function nextEditorDiskOrder(): number {
  return ++editorDiskOrderCounter
}

/** Record owns buffer state under file identity (or private tab ID); OpenFile mirrors update atomically for existing readers. */
export type EditorBufferRecord = Pick<
  OpenFile,
  'isDirty' | 'lastKnownDiskSignature' | 'externalMutation' | 'pendingOwnerMigration'
> & {
  seedOrder: number
  diskOrder: number
  committedDiskOrder?: number
}

const orderOnlyChildren = new WeakMap<EditorBufferRecords, EditorBufferRecords>()
const markOrderOnly = (next: EditorBufferRecords, base: EditorBufferRecords): EditorBufferRecords =>
  orderOnlyChildren.set(base, next) && next
export const isOrderOnlyEditorBufferWrite = (
  base: EditorBufferRecords,
  next: EditorBufferRecords
): boolean => orderOnlyChildren.get(base) === next

export type EditorBufferRecords = Record<string, EditorBufferRecord>

export type EditorBufferWrite = { openFiles: OpenFile[]; editorBuffers: EditorBufferRecords }

export type EditorBufferState = EditorBufferWrite &
  EditorBufferViewIndex & {
    editorDrafts?: Record<string, string>
    editorBufferDetached?: EditorBufferDetachments
    editorBufferKept?: EditorBufferKeptRecords
    editorBufferKeepRequest?: EditorBufferKeepRequest
  }

export const EDITOR_BUFFER_FIELDS = [
  'isDirty',
  'lastKnownDiskSignature',
  'externalMutation',
  'pendingOwnerMigration'
] as const satisfies readonly (keyof EditorBufferRecord)[]

export function stripEditorBufferTransientFields(
  patch: Partial<EditorBufferRecord>
): Partial<Pick<OpenFile, (typeof EDITOR_BUFFER_FIELDS)[number]>> {
  const { seedOrder: _s, diskOrder: _d, committedDiskOrder: _c, ...mirror } = patch
  return mirror
}

export function withFreshEditorDiskOrder(record: EditorBufferRecord): EditorBufferRecord {
  const order = nextEditorDiskOrder()
  return {
    ...stripEditorBufferTransientFields(record),
    isDirty: record.isDirty,
    seedOrder: order,
    diskOrder: order
  }
}

export function editorBufferRecordFromFile(file: OpenFile): EditorBufferRecord {
  const order = nextEditorDiskOrder()
  return {
    isDirty: file.isDirty,
    lastKnownDiskSignature: file.lastKnownDiskSignature,
    externalMutation: file.externalMutation,
    pendingOwnerMigration: file.pendingOwnerMigration,
    seedOrder: order,
    diskOrder: order
  }
}

export function liveEditorBufferRecord(
  state: Pick<EditorBufferState, 'editorBuffers' | 'editorBufferIdOf'>,
  fileId: string
): { recordId: string; record: EditorBufferRecord } | null {
  const recordId = state.editorBufferIdOf[fileId]
  return recordId !== undefined && Object.hasOwn(state.editorBuffers, recordId)
    ? { recordId, record: state.editorBuffers[recordId] }
    : null
}

export function invalidateEditorBufferRecord(
  records: EditorBufferRecords,
  recordId: string,
  ticket = nextEditorDiskOrder()
): { editorBuffers: EditorBufferRecords; diskOrder: number } | null {
  const record = Object.hasOwn(records, recordId) ? records[recordId] : undefined
  if (!record || ticket <= record.diskOrder) {
    return null
  }
  return {
    editorBuffers: markOrderOnly(
      { ...records, [recordId]: { ...record, diskOrder: ticket } },
      records
    ),
    diskOrder: ticket
  }
}

export function invalidateEditorBufferRecordForFile(
  state: Pick<EditorBufferState, 'editorBuffers' | 'editorBufferIdOf'>,
  fileId: string,
  ticket = nextEditorDiskOrder()
): { editorBuffers: EditorBufferRecords } | undefined {
  const live = liveEditorBufferRecord(state, fileId)
  const next = live && invalidateEditorBufferRecord(state.editorBuffers, live.recordId, ticket)
  return next ? { editorBuffers: next.editorBuffers } : undefined
}

/** The file's record; a missing one is seeded from the tab, never from defaults. */
export function editorBufferOf(
  state: Pick<EditorBufferState, 'editorBuffers' | 'editorBufferIdOf' | 'editorBufferViews'>,
  file: OpenFile
): EditorBufferRecord {
  return (
    state.editorBuffers[editorBufferIdOfView(state, file.id)] ?? editorBufferRecordFromFile(file)
  )
}

export function editorBufferMirrorMismatch(
  file: OpenFile,
  record: EditorBufferRecord
): keyof EditorBufferRecord | null {
  return EDITOR_BUFFER_FIELDS.find((field) => !Object.is(file[field], record[field])) ?? null
}

/** Writes `patch` to the file's record and every view's mirror in one update; `tabPatch` lands on `fileId` only. */
export function writeEditorBuffer(
  state: EditorBufferState,
  fileId: string,
  patch: Partial<EditorBufferRecord>,
  tabPatch?: Partial<OpenFile>
): EditorBufferWrite {
  const recordId = editorBufferIdOfView(state, fileId)
  const viewIds = new Set(editorBufferViewIds(state, recordId))
  viewIds.add(fileId)
  const mirrorPatch = stripEditorBufferTransientFields(patch)
  const mirrorKeys = EDITOR_BUFFER_FIELDS.filter((field) => Object.hasOwn(mirrorPatch, field))
  const tabKeys = tabPatch ? (Object.keys(tabPatch) as (keyof OpenFile)[]) : []
  const existing = Object.hasOwn(state.editorBuffers, recordId)
    ? state.editorBuffers[recordId]
    : undefined
  if (
    existing &&
    tabKeys.length === 0 &&
    !Object.hasOwn(patch, 'seedOrder') &&
    !mirrorKeys.some((field) => !Object.is(existing[field], mirrorPatch[field]))
  ) {
    const next = { ...state.editorBuffers, [recordId]: { ...existing, ...patch } }
    return { openFiles: state.openFiles, editorBuffers: markOrderOnly(next, state.editorBuffers) }
  }
  let editorBuffers = state.editorBuffers
  let openFilesChanged = false
  const openFiles = state.openFiles.map((file) => {
    if (!viewIds.has(file.id)) {
      return file
    }
    if (editorBuffers === state.editorBuffers) {
      editorBuffers = {
        ...editorBuffers,
        [recordId]: { ...(editorBuffers[recordId] ?? editorBufferRecordFromFile(file)), ...patch }
      }
    }
    if (
      !mirrorKeys.some((field) => !Object.is(file[field], mirrorPatch[field])) &&
      !(file.id === fileId && tabKeys.some((key) => !Object.is(file[key], tabPatch![key])))
    ) {
      return file
    }
    openFilesChanged = true
    return file.id === fileId
      ? { ...file, ...tabPatch, ...mirrorPatch }
      : { ...file, ...mirrorPatch }
  })
  return { openFiles: openFilesChanged ? openFiles : state.openFiles, editorBuffers }
}

/** Writes `patch` through the file's record; returns `state` itself when the record already holds it. */
export function updateEditorBuffer<TState extends EditorBufferState>(
  state: TState,
  fileId: string,
  patch: Partial<EditorBufferRecord>
): TState | EditorBufferWrite {
  const file = state.openFiles.find((candidate) => candidate.id === fileId)
  if (!file) {
    return state
  }
  const record = editorBufferOf(state, file)
  // Why the mirror too: a view must never keep showing a value its record no longer holds.
  const mirrorChanges = EDITOR_BUFFER_FIELDS.some(
    (field) =>
      Object.hasOwn(patch, field) &&
      (!Object.is(record[field], patch[field]) || !Object.is(file[field], patch[field]))
  )
  const orderChanges =
    (Object.hasOwn(patch, 'diskOrder') && !Object.is(record.diskOrder, patch.diskOrder)) ||
    (Object.hasOwn(patch, 'committedDiskOrder') &&
      !Object.is(record.committedDiskOrder, patch.committedDiskOrder))
  return mirrorChanges || orderChanges ? writeEditorBuffer(state, fileId, patch) : state
}

/** Adopt host-mirror buffer state atomically. Older hosts send dirty per tab, so OR across record views and mirror flag to openFiles for caller’s session-sync patch. */
export function adoptMirroredEditorBuffers(
  records: EditorBufferRecords,
  openFiles: OpenFile[],
  index: EditorBufferViewIndex
): { editorBuffers: EditorBufferRecords; views: OpenFile[] } {
  const adopted = new Map<string, EditorBufferRecord>()
  for (const file of openFiles) {
    const recordId = editorBufferIdOfView(index, file.id)
    if (file.mirroredFromRuntimeSession !== true) {
      continue
    }
    const prior = adopted.get(recordId)
    adopted.set(
      recordId,
      prior
        ? { ...prior, isDirty: prior.isDirty || file.isDirty }
        : editorBufferRecordFromFile(file)
    )
  }
  let editorBuffers = records
  for (const [recordId, record] of adopted) {
    const current = records[recordId]
    if (
      current &&
      EDITOR_BUFFER_FIELDS.every((field) => Object.is(current[field], record[field]))
    ) {
      continue
    }
    editorBuffers = editorBuffers === records ? { ...records } : editorBuffers
    editorBuffers[recordId] = current
      ? {
          ...record,
          seedOrder: current.seedOrder,
          diskOrder: current.diskOrder,
          committedDiskOrder: current.committedDiskOrder
        }
      : record
  }
  let mirrored = false
  const nextOpenFiles = openFiles.map((file) => {
    const record = adopted.get(editorBufferIdOfView(index, file.id))
    // Why dirty only: it is the one field ORed across views; the rest each view publishes itself.
    if (!record || file.isDirty === record.isDirty) {
      return file
    }
    mirrored = true
    return { ...file, isDirty: record.isDirty }
  })
  return { editorBuffers, views: mirrored ? nextOpenFiles : openFiles }
}

const MOVED_EDITOR_BUFFER_PREFIX = 'moved:'
const CARRIED_EDITOR_BUFFER_PREFIX = 'carried:'

/** A record a rename carried to its new path, before the middleware joins it there. */
export function isMovedEditorBufferId(recordId: string): boolean {
  return recordId.startsWith(MOVED_EDITOR_BUFFER_PREFIX)
}

/** Rekey migrated records to transient IDs in same tab update; middleware then joins new file identity. rename marks moved disk content, outranking clean destination records. */
export function rekeyEditorBuffers(
  state: Pick<EditorBufferState, 'editorBuffers' | 'editorBufferIdOf' | 'editorBufferViews'>,
  openFiles: readonly OpenFile[],
  migrations: ReadonlyMap<string, string>,
  kind: 'rename' | 'carry',
  patchFor?: (file: OpenFile) => Partial<EditorBufferRecord> | undefined
): Pick<EditorBufferState, 'editorBuffers' | 'editorBufferIdOf'> {
  const moved = openFiles.filter((file) => migrations.has(file.id))
  if (moved.length === 0) {
    return { editorBuffers: state.editorBuffers, editorBufferIdOf: state.editorBufferIdOf }
  }
  const editorBuffers = { ...state.editorBuffers }
  const editorBufferIdOf = { ...state.editorBufferIdOf }
  const prefix = kind === 'rename' ? MOVED_EDITOR_BUFFER_PREFIX : CARRIED_EDITOR_BUFFER_PREFIX
  for (const file of moved) {
    const carried = `${prefix}${editorBufferIdOfView(state, file.id)}`
    editorBuffers[carried] ??= { ...editorBufferOf(state, file), ...patchFor?.(file) }
    delete editorBufferIdOf[file.id]
  }
  // Why a second pass: a swap of two ids must not delete the entry it just wrote.
  for (const file of moved) {
    const newId = migrations.get(file.id) ?? file.id
    editorBufferIdOf[newId] = `${prefix}${editorBufferIdOfView(state, file.id)}`
  }
  return { editorBuffers, editorBufferIdOf }
}

/** Keeps one record per record id of the open tabs: seeds a record from its first view, drops ones with no view. */
export function reconcileEditorBufferMembership(
  records: EditorBufferRecords,
  openFiles: readonly OpenFile[],
  index: EditorBufferViewIndex
): EditorBufferRecords {
  let next = records
  const ids = new Set<string>()
  for (const file of openFiles) {
    const recordId = editorBufferIdOfView(index, file.id)
    ids.add(recordId)
    if (!Object.hasOwn(next, recordId)) {
      next = next === records ? { ...records } : next
      next[recordId] = editorBufferRecordFromFile(file)
    }
  }
  for (const id of Object.keys(next)) {
    if (!ids.has(id)) {
      next = next === records ? { ...records } : next
      delete next[id]
    }
  }
  return next
}
