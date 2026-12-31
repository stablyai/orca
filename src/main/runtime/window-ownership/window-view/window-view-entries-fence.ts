import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import { isPlainRecord } from '#shared/validation/plain-record'
import { MAIN_WINDOW_KEY, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import { setSafeProp } from '#shared/workspace-layout/persistence/stored-record-fields'
import type {
  WorkspaceSessionEntriesPatch,
  WorkspaceSessionFieldEntryChanges
} from '#shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  createSessionEntryKeyAccess,
  type SessionEntryKeyAccess
} from '../session-entry-key-access'
import {
  CLOSE_INTENT_FIELD_SET,
  fenceCloseIntentEntriesDiff
} from './window-view-close-intent-frontmatter-fence'
import type { CloseIntentProvenanceTracker } from './window-view-close-intent-provenance'
import { SECONDARY_PRESERVED_GLOBAL_FIELD_SET } from './window-view-global-field-fence'
import { mergeProtectedEntriesSetValue } from './window-view-protected-entry-merge'
import {
  filterRecordByKeys,
  isOwnedBySender,
  type WorkspaceOwnerLookup
} from './window-view-record-fence'
import { fenceWindowSessionPatch, type FencedWindowViewUpdate } from './window-view-save-fence'
import { withSharedSplitSelection } from './window-view-shared-split'
import type { WorkspaceShareLookup } from './window-view-split-fence'

/** The changes a window may make to one field; a value it may write but not drop keeps the stored parts it omits. */
function permittedEntryChanges(
  stored: WorkspaceSessionState,
  field: string,
  diff: WorkspaceSessionFieldEntryChanges,
  { canWrite, canDrop }: SessionEntryKeyAccess
): WorkspaceSessionFieldEntryChanges & { readonly rejected: boolean } {
  const sentSet: Record<string, unknown> = isPlainRecord(diff.set) ? diff.set : {}
  const sentRemove = diff.remove ?? []
  const set = filterRecordByKeys(sentSet, canWrite) ?? {}
  const remove = sentRemove.filter((key) => canWrite(key) && (!canDrop || canDrop(key)))
  const storedFields: Record<string, unknown> = stored
  const storedEntries = storedFields[field]
  if (canDrop && isPlainRecord(storedEntries)) {
    for (const [key, value] of Object.entries(set)) {
      if (!canDrop(key) && Object.hasOwn(storedEntries, key)) {
        setSafeProp(set, key, mergeProtectedEntriesSetValue(field, storedEntries[key], value))
      }
    }
  }
  return {
    set,
    remove,
    rejected:
      Object.keys(set).length < Object.keys(sentSet).length || remove.length < sentRemove.length
  }
}

/** Fence a session:patch-entries payload before applying it to the stored partition. */
export function fenceWindowSessionEntriesPatch(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionEntriesPatch,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup,
  hasSecondaryClaims?: boolean,
  closeIntentProvenance?: CloseIntentProvenanceTracker,
  shareOf?: WorkspaceShareLookup,
  canDropStoredWorkspace?: (workspace: WorkspaceIdentity) => boolean
): {
  readonly entriesPatch: WorkspaceSessionEntriesPatch
  readonly windowViewUpdate: FencedWindowViewUpdate | null
  readonly rejectedForeignWrite: boolean
} {
  if (hasSecondaryClaims === false && senderWindowKey === MAIN_WINDOW_KEY) {
    if (incoming.fields) {
      closeIntentProvenance?.syncSingleWindowMainSave(stored, incoming.fields, true)
    }
    if (incoming.entries) {
      closeIntentProvenance?.syncSingleWindowMainEntriesPatch(stored, incoming.entries)
    }
    return { entriesPatch: incoming, windowViewUpdate: null, rejectedForeignWrite: false }
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const keyAccessOf = createSessionEntryKeyAccess({
    stored,
    incoming,
    partition,
    senderWindowKey,
    ownerOf,
    ownsWorkspace,
    shareOf,
    canDropStoredWorkspace
  })
  const {
    patch: fencedFields,
    windowViewUpdate: fieldsViewUpdate,
    rejectedForeignWrite: fieldsRejected
  } = fenceWindowSessionPatch(
    stored,
    incoming.fields,
    hostId,
    senderWindowKey,
    ownerOf,
    hasSecondaryClaims,
    closeIntentProvenance,
    shareOf,
    canDropStoredWorkspace
  )
  const windowViewUpdate =
    senderWindowKey === MAIN_WINDOW_KEY
      ? fieldsViewUpdate
      : withSharedSplitSelection(
          fieldsViewUpdate,
          incoming.entries.activeGroupIdByWorktree?.set,
          shareOf ? { senderWindowKey, partition, shareOf } : undefined,
          ownsWorkspace
        )
  let rejectedForeignWrite = fieldsRejected
  const fencedEntries: WorkspaceSessionEntriesPatch['entries'] = {}
  for (const [field, diff] of Object.entries(incoming.entries)) {
    if (!diff) {
      continue
    }
    if (senderWindowKey !== MAIN_WINDOW_KEY && SECONDARY_PRESERVED_GLOBAL_FIELD_SET.has(field)) {
      rejectedForeignWrite = true
      continue
    }
    if (CLOSE_INTENT_FIELD_SET.has(field)) {
      const merged = fenceCloseIntentEntriesDiff({
        stored,
        field,
        diff,
        ownerOf,
        senderWindowKey,
        provenance: closeIntentProvenance
      })
      if (merged) {
        Object.assign(fencedEntries, { [field]: merged })
      }
      continue
    }
    const access = keyAccessOf(field, diff.set)
    if (!access) {
      Object.assign(fencedEntries, { [field]: diff })
      continue
    }
    const { set, remove, rejected } = permittedEntryChanges(stored, field, diff, access)
    rejectedForeignWrite ||= rejected
    if (Object.keys(set).length > 0 || remove.length > 0) {
      Object.assign(fencedEntries, { [field]: { set, remove } })
    }
  }
  return {
    entriesPatch: { fields: fencedFields, entries: fencedEntries },
    windowViewUpdate,
    rejectedForeignWrite
  }
}
