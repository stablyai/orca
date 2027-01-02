import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { Worktree } from '#shared/worktree/types'
import type { AppState } from '@/store/types'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { applyWorktreeMetaToRow } from './worktree-meta-update-application'
import type { WorktreeMetaBatchUpdate } from './worktree-meta-update-options'

const REVERTIBLE_FIELDS = [
  'isPinned',
  'workspaceStatus',
  'manualOrder',
  'displayName',
  'comment',
  'pendingFirstAgentMessageRename',
  'firstAgentMessageRenameError'
] as const

type RevertibleField = (typeof REVERTIBLE_FIELDS)[number]
type RevertibleValues = Partial<Pick<WorktreeMeta, RevertibleField>> &
  Pick<Worktree, 'displayNameMode'>

type UnsavedField = {
  /** The last value the host is known to hold; a second failed write must not restore the first. */
  confirmed: RevertibleValues
  pending: number
  newestWrite: number
}

export type UnsavedRowWrite = {
  worktreeId: string
  executionHostId: ExecutionHostId
  id: number
  fields: { field: RevertibleField; key: string }[]
  values: RevertibleValues
}

const unsavedFields = new Map<string, UnsavedField>()
let lastWriteId = 0

function copyField<Field extends RevertibleField>(
  to: RevertibleValues,
  from: RevertibleValues,
  field: Field
): void {
  to[field] = from[field]
  if (field === 'displayName') {
    to.displayNameMode = from.displayNameMode
  }
}

/** Call with the state from before the optimistic write, and end every write with one of the below. */
export function beginRowWrite(
  before: AppState,
  { worktreeId, updates, executionHostId }: WorktreeMetaBatchUpdate
): UnsavedRowWrite | null {
  const written = REVERTIBLE_FIELDS.filter((field) => field in updates)
  const row = written.length > 0 && findKnownWorktreeById(before, worktreeId, executionHostId)
  if (!row) {
    return null
  }
  const hostId = executionHostId ?? row.hostId ?? 'local'
  const id = ++lastWriteId
  const fields = written.map((field) => {
    const key = `${composeWorktreeHostIdentity(hostId, worktreeId)}\0${field}`
    const unsaved = unsavedFields.get(key) ?? { confirmed: {}, pending: 0, newestWrite: id }
    if (unsaved.pending === 0) {
      copyField(unsaved.confirmed, row, field)
    }
    unsaved.pending += 1
    unsaved.newestWrite = id
    unsavedFields.set(key, unsaved)
    return { field, key }
  })
  // A cleared name shows as the branch name, so only the applied row tells what a failure must undo.
  const values = 'displayName' in updates ? applyWorktreeMetaToRow(row, updates) : updates
  return { worktreeId, executionHostId: hostId, id, fields, values }
}

export function endRowWrite(write: UnsavedRowWrite | null, saved: boolean): void {
  if (!write) {
    return
  }
  for (const { field, key } of write.fields) {
    const unsaved = unsavedFields.get(key)
    if (!unsaved) {
      continue
    }
    if (saved) {
      copyField(unsaved.confirmed, write.values, field)
    }
    unsaved.pending -= 1
    if (unsaved.pending === 0) {
      unsavedFields.delete(key)
    }
  }
}

/** Ends a failed write; returns what puts the saved values back, unless the row shows a newer one. */
export function failRowWrite(
  state: AppState,
  write: UnsavedRowWrite | null
): WorktreeMetaBatchUpdate | null {
  if (!write) {
    return null
  }
  const { worktreeId, executionHostId, id, fields, values } = write
  const row = findKnownWorktreeById(state, worktreeId, executionHostId)
  const updates: RevertibleValues = {}
  for (const { field, key } of fields) {
    const unsaved = unsavedFields.get(key)
    if (unsaved?.newestWrite === id && row && Object.is(row[field], values[field])) {
      copyField(updates, unsaved.confirmed, field)
    }
  }
  endRowWrite(write, false)
  return Object.keys(updates).length > 0 ? { worktreeId, executionHostId, updates } : null
}
