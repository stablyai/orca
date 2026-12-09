import type { AgentSessionRewindCheckpointAvailability } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { readFolderCheckpoint, type FolderCheckpointWorkspace } from './folder-rewind-checkpoint'
import { hasGitCheckpointRef } from './git-checkpoint-restore'
import {
  CLEANUP_TIMEOUT_MS,
  unavailableReasonForCheckpointStatus,
  type RewindCheckpointWorkspaceBusyCheck
} from './rewind-checkpoint-budget'
import type { RewindCheckpointStorage } from './rewind-checkpoint-storage'

export type CheckpointAvailabilityInput = {
  sessionId: string
  itemId: string
  isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck
  folderWorkspace?: FolderCheckpointWorkspace | null
  signal?: AbortSignal
}

export async function checkRewindCheckpointAvailability(
  storage: RewindCheckpointStorage,
  input: CheckpointAvailabilityInput
): Promise<AgentSessionRewindCheckpointAvailability> {
  if (storage.isClosed || input.signal?.aborted) {
    return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
  }
  const row = await storage
    .read({ kind: 'lookup', sessionId: input.sessionId, itemId: input.itemId }, input.signal)
    .catch(() => null)
  if (input.signal?.aborted) {
    return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
  }
  if (!row) {
    return { canRestoreFiles: false, reason: 'no-checkpoint' }
  }
  if (
    input.folderWorkspace === null ||
    (input.folderWorkspace && input.folderWorkspace.cwd !== row.cwd)
  ) {
    return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
  }
  if (row.status !== 'ready' && row.status !== 'folder-ready') {
    return { canRestoreFiles: false, reason: unavailableReasonForCheckpointStatus(row.status) }
  }
  if (await input.isWorkspaceBusy(row.cwd, row.wslDistro, input.sessionId, input.signal)) {
    return { canRestoreFiles: false, reason: 'workspace-busy' }
  }
  if (input.signal?.aborted) {
    return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
  }
  if (row.status === 'folder-ready') {
    if (!input.folderWorkspace) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    const baseline = await storage
      .read({ kind: 'folder-baseline', sessionId: row.sessionId, itemId: row.itemId }, input.signal)
      .catch(() => null)
    const available =
      baseline &&
      (await readFolderCheckpoint(input.folderWorkspace, row.cwd, baseline, input.signal).then(
        () => !input.signal?.aborted,
        () => false
      ))
    return available
      ? { canRestoreFiles: true }
      : { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
  }
  const exists = await hasGitCheckpointRef(
    {
      cwd: row.cwd,
      wslDistro: row.wslDistro,
      ...(input.signal ? { signal: input.signal } : {}),
      timeoutMs: CLEANUP_TIMEOUT_MS
    },
    row.checkpointRef
  ).catch(() => false)
  return exists
    ? { canRestoreFiles: true }
    : { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
}
