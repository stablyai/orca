import {
  normalizeExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { ownedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import type {
  WorkspaceSessionEntriesPatch,
  WorkspaceSessionFieldEntryChanges
} from '#shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import {
  closeIntentIdentityKey,
  isCloseIntentField,
  type CloseIntentField,
  type CloseIntentLike,
  type CloseIntentProvenanceTracker
} from './window-view-close-intent-provenance'
import { isOwnedBySender, type WorkspaceOwnerLookup } from './window-view-record-fence'
import { isPlainRecord } from '#shared/validation/plain-record'

export const CLOSE_INTENT_FIELD_SET: ReadonlySet<string> = new Set([
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment'
])

export type MarkdownFileOwnership = 'owned' | 'foreign' | 'unknown'

function resolveEditorFileIdOwnership(
  fileId: string,
  ownerOf: WorkspaceOwnerLookup,
  senderWindowKey: string,
  partition: ExecutionHostId
): MarkdownFileOwnership {
  if (!fileId.startsWith('editor:')) {
    return 'unknown'
  }
  const parts = fileId.split(':')
  if (parts.length < 4) {
    return 'unknown'
  }
  try {
    const worktreeId = decodeURIComponent(parts[1] ?? '')
    const runtimeKey = decodeURIComponent(parts[2] ?? '')
    if (!worktreeId) {
      return 'unknown'
    }
    const hostId =
      !runtimeKey || runtimeKey === 'local'
        ? partition
        : (normalizeExecutionHostId(runtimeKey) ?? toRuntimeExecutionHostId(runtimeKey))
    return isOwnedBySender(ownerOf, senderWindowKey, hostId, worktreeId) ? 'owned' : 'foreign'
  } catch {
    return 'unknown'
  }
}

export function createMarkdownFileOwnershipClassifier(
  stored: WorkspaceSessionState,
  incoming: Pick<WorkspaceSessionPatch, 'openFilesByWorktree'>,
  ownerOf: WorkspaceOwnerLookup,
  senderWindowKey: string,
  partition: ExecutionHostId
): (fileId: string) => MarkdownFileOwnership {
  const ownedFiles = new Set<string>()
  const foreignFiles = new Set<string>()
  const indexFiles = (openFilesByWorktree: WorkspaceSessionState['openFilesByWorktree']): void => {
    for (const [worktreeId, files] of Object.entries(openFilesByWorktree ?? {})) {
      const target = isOwnedBySender(ownerOf, senderWindowKey, partition, worktreeId)
        ? ownedFiles
        : foreignFiles
      for (const file of files) {
        target.add(file.filePath)
        target.add(ownedEditorFileId(file.filePath, worktreeId, file.runtimeEnvironmentId))
      }
    }
  }
  indexFiles(stored.openFilesByWorktree)
  indexFiles(incoming.openFilesByWorktree)

  return (fileId: string): MarkdownFileOwnership => {
    const parsed = resolveEditorFileIdOwnership(fileId, ownerOf, senderWindowKey, partition)
    if (parsed !== 'unknown') {
      return parsed
    }
    const inOwned = ownedFiles.has(fileId)
    const inForeign = foreignFiles.has(fileId)
    if (inOwned && !inForeign) {
      return 'owned'
    }
    if (inForeign && !inOwned) {
      return 'foreign'
    }
    return 'unknown'
  }
}

export function mergeMarkdownFrontmatterVisible(
  stored: Readonly<Record<string, boolean>> | undefined,
  incoming: Readonly<Record<string, boolean>> | undefined,
  classify: (fileId: string) => MarkdownFileOwnership,
  canDropFile?: (fileId: string) => boolean
): Record<string, boolean> | undefined {
  if (incoming === undefined) {
    return stored ? { ...stored } : undefined
  }
  const merged: Record<string, boolean> = {}
  // Keep foreign, unattributed, and unhydrated stored entries; hydrated owned entries omitted from incoming were deleted.
  for (const [fileId, visible] of Object.entries(stored ?? {})) {
    if (
      classify(fileId) !== 'owned' ||
      (canDropFile && !canDropFile(fileId) && !Object.hasOwn(incoming, fileId))
    ) {
      merged[fileId] = visible
    }
  }
  for (const [fileId, visible] of Object.entries(incoming)) {
    if (classify(fileId) !== 'foreign') {
      merged[fileId] = visible
    }
  }
  return merged
}

export function ownsCloseIntentForEnvironment(
  ownerOf: WorkspaceOwnerLookup,
  senderWindowKey: string,
  environmentId: string,
  worktreeId: string
): boolean {
  const hostId = normalizeExecutionHostId(environmentId) ?? toRuntimeExecutionHostId(environmentId)
  return isOwnedBySender(ownerOf, senderWindowKey, hostId, worktreeId)
}

export function mergeCloseIntentListForEnvironment<T extends CloseIntentLike>(params: {
  readonly field: CloseIntentField
  readonly envId: string
  readonly storedList: readonly T[] | undefined
  readonly incomingList: readonly T[] | undefined
  readonly senderWindowKey: string
  readonly ownsIntent: (worktreeId: string) => boolean
  readonly provenance?: CloseIntentProvenanceTracker
}): T[] {
  const { field, envId, storedList, incomingList, senderWindowKey, ownsIntent, provenance } = params
  const storedByKey = new Map<string, T>()
  for (const intent of storedList ?? []) {
    storedByKey.set(closeIntentIdentityKey(field, intent), intent)
  }
  const incomingByKey = new Map<string, T>()
  for (const intent of incomingList ?? []) {
    const key = closeIntentIdentityKey(field, intent)
    if (
      ownsIntent(intent.worktreeId) ||
      provenance?.isRecordedBy(field, envId, key, senderWindowKey)
    ) {
      incomingByKey.set(key, intent)
    }
  }

  const merged: T[] = []
  const seenKeys = new Set<string>()
  for (const intent of storedList ?? []) {
    const key = closeIntentIdentityKey(field, intent)
    const incomingMatch = incomingByKey.get(key)
    if (incomingMatch) {
      merged.push(incomingMatch)
      seenKeys.add(key)
      provenance?.noteObserved(field, envId, key, senderWindowKey)
      continue
    }
    const ownsWorkspace = ownsIntent(intent.worktreeId)
    const canClear = provenance
      ? provenance.canWindowClear(field, envId, key, senderWindowKey, ownsWorkspace)
      : ownsWorkspace
    if (!canClear) {
      merged.push(intent)
      seenKeys.add(key)
    } else {
      provenance?.forget(field, envId, key, senderWindowKey, intent.closedAt)
    }
  }
  for (const intent of incomingList ?? []) {
    const key = closeIntentIdentityKey(field, intent)
    if (
      seenKeys.has(key) ||
      !ownsIntent(intent.worktreeId) ||
      provenance?.isStaleClearedIntent(field, envId, key, senderWindowKey, intent.closedAt)
    ) {
      continue
    }
    merged.push(intent)
    seenKeys.add(key)
    if (!storedByKey.has(key)) {
      provenance?.noteRecorded(field, envId, key, senderWindowKey)
    }
  }
  return merged
}

type CloseIntentMerge<T extends CloseIntentLike> = {
  stored: Readonly<Record<string, readonly T[]>> | undefined
  incoming: Readonly<Record<string, readonly T[]>> | undefined
  ownerOf: WorkspaceOwnerLookup
  senderWindowKey: string
  field: CloseIntentField
  provenance?: CloseIntentProvenanceTracker
}

export function mergeCloseIntentsByEnvironment<T extends CloseIntentLike>({
  stored,
  incoming,
  ownerOf,
  senderWindowKey,
  field,
  provenance
}: CloseIntentMerge<T>): Record<string, T[]> | undefined {
  if (incoming === undefined) {
    if (!stored) {
      return undefined
    }
    const copy: Record<string, T[]> = {}
    for (const [envId, list] of Object.entries(stored)) {
      copy[envId] = [...list]
    }
    return copy
  }
  const merged: Record<string, T[]> = {}
  const envIds = new Set([...Object.keys(stored ?? {}), ...Object.keys(incoming)])
  for (const envId of envIds) {
    const combined = mergeCloseIntentListForEnvironment({
      field,
      envId,
      storedList: stored?.[envId],
      incomingList: incoming[envId],
      senderWindowKey,
      ownsIntent: (worktreeId) =>
        ownsCloseIntentForEnvironment(ownerOf, senderWindowKey, envId, worktreeId),
      provenance
    })
    if (combined.length > 0) {
      merged[envId] = combined
    }
  }
  return merged
}

function isCloseIntentArray(value: unknown): value is readonly CloseIntentLike[] {
  return (
    Array.isArray(value) &&
    value.every((item) => isPlainRecord(item) && typeof item.worktreeId === 'string')
  )
}

/** Fence an entries-patch diff for a close-intent map by merging per-environment workspace ownership. */
export function fenceCloseIntentEntriesDiff(params: {
  readonly stored: WorkspaceSessionState
  readonly field: string
  readonly diff: WorkspaceSessionFieldEntryChanges
  readonly ownerOf: WorkspaceOwnerLookup
  readonly senderWindowKey: string
  readonly provenance?: CloseIntentProvenanceTracker
}): WorkspaceSessionEntriesPatch['entries'][keyof WorkspaceSessionState] | undefined {
  const { stored, field, diff, ownerOf, senderWindowKey, provenance } = params
  if (!isCloseIntentField(field)) {
    return undefined
  }
  const storedEnvRecord: Readonly<Record<string, readonly CloseIntentLike[]>> | undefined =
    field === 'clientHostedBrowserCloseIntentsByEnvironment'
      ? stored.clientHostedBrowserCloseIntentsByEnvironment
      : stored.pairedTerminalTabCloseIntentsByEnvironment
  const mergedSet: Record<string, readonly CloseIntentLike[]> = {}
  const mergedRemove: string[] = []
  const rawSet: unknown = diff.set
  if (isPlainRecord(rawSet)) {
    for (const [envId, list] of Object.entries(rawSet)) {
      if (!isCloseIntentArray(list)) {
        continue
      }
      const combined = mergeCloseIntentListForEnvironment({
        field,
        envId,
        storedList: storedEnvRecord?.[envId],
        incomingList: list,
        senderWindowKey,
        ownsIntent: (worktreeId) =>
          ownsCloseIntentForEnvironment(ownerOf, senderWindowKey, envId, worktreeId),
        provenance
      })
      if (combined.length > 0) {
        mergedSet[envId] = combined
      } else if (storedEnvRecord?.[envId]) {
        mergedRemove.push(envId)
      }
    }
  }
  for (const envId of diff.remove ?? []) {
    const remaining = mergeCloseIntentListForEnvironment({
      field,
      envId,
      storedList: storedEnvRecord?.[envId],
      incomingList: [],
      senderWindowKey,
      ownsIntent: (worktreeId) =>
        ownsCloseIntentForEnvironment(ownerOf, senderWindowKey, envId, worktreeId),
      provenance
    })
    if (remaining.length > 0) {
      mergedSet[envId] = remaining
    } else {
      mergedRemove.push(envId)
    }
  }
  if (Object.keys(mergedSet).length === 0 && mergedRemove.length === 0) {
    return undefined
  }
  return { set: mergedSet, remove: mergedRemove }
}
