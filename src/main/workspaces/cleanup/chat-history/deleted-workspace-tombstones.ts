import { isAbsolute } from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { RuntimeWorktreeLifecycleEvent } from '../../../runtime/workspaces/lifecycle/worktree-lifecycle-event'

// Device-prefixed paths (`\\?\`, `\\.\`) can hide a WSL share, and cleanup never touches them.
const isRecordableLocalPath = (path: string): boolean =>
  isAbsolute(path) && !parseWslUncPath(path) && !/^[\\/]{2}[?.][\\/]/.test(path)

function sanitizeLocalPaths(
  primaryPath: string,
  priorPaths: readonly string[] | undefined
): string[] | undefined {
  if (!priorPaths?.length) {
    return undefined
  }
  const seen = new Set<string>([primaryPath])
  const out: string[] = []
  for (const candidate of priorPaths) {
    if (
      typeof candidate === 'string' &&
      candidate.length > 0 &&
      isRecordableLocalPath(candidate) &&
      !seen.has(candidate)
    ) {
      seen.add(candidate)
      out.push(candidate)
    }
  }
  return out.length > 0 ? out : undefined
}

/** Records a bounded tombstone for every deleted local, non-WSL workspace, regardless of setting. */
export function recordDeletedWorkspaceTombstoneFromLifecycle(
  store: Pick<RuntimeStore, 'recordDeletedWorkspaceFolder'> | null | undefined,
  event: RuntimeWorktreeLifecycleEvent,
  now = Date.now()
): boolean {
  if (event.kind !== 'removed' || event.isArchive || !store?.recordDeletedWorkspaceFolder) {
    return false
  }
  if (normalizeExecutionHostId(event.hostId) !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (!event.worktreeId || !event.path || !isRecordableLocalPath(event.path)) {
    return false
  }
  const priorPaths = sanitizeLocalPaths(event.path, event.priorPaths)
  store.recordDeletedWorkspaceFolder(
    {
      path: event.path,
      ...(priorPaths ? { priorPaths } : {}),
      worktreeId: event.worktreeId,
      removedAt: now
    },
    now,
    event.isReplay ? { preserveExisting: true } : undefined
  )
  return true
}

/** Best-effort save of a just-recorded tombstone; a lost one only makes a later cleanup keep chats. */
export async function flushDeletedWorkspaceTombstone(
  store: Pick<RuntimeStore, 'flushPendingOrThrowAsync'>
): Promise<void> {
  await store
    .flushPendingOrThrowAsync?.({ drainToStableGeneration: false, trackedOnly: true })
    .catch(() => {})
}
