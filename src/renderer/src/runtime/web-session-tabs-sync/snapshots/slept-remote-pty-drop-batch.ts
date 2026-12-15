import { applySleptRemoteMirroredPtyDrops } from './store-patch'

type SleptDropBatch = Map<string, Set<string>>

const bufferedDropsByEnvironment = new Map<string, SleptDropBatch>()

/** Buffer committed-slept remote PTY drops until the stream's initial `ready` frame. */
export function beginSleptRemoteMirroredPtyDropBatch(environmentId: string): object {
  flushSleptRemoteMirroredPtyDropBatch(environmentId)
  const batch: SleptDropBatch = new Map()
  bufferedDropsByEnvironment.set(environmentId, batch)
  return batch
}

/** Flush buffered committed-slept drops for `environmentId` in one store write. */
export function flushSleptRemoteMirroredPtyDropBatch(environmentId: string, token?: object): void {
  const batch = bufferedDropsByEnvironment.get(environmentId)
  if (!batch || (token !== undefined && batch !== token)) {
    return
  }
  bufferedDropsByEnvironment.delete(environmentId)
  if (batch.size === 0) {
    return
  }
  applySleptRemoteMirroredPtyDrops(batch)
}

/** Queue a workspace's committed-slept remote PTYs during pre-`ready` replay, or apply immediately once live. */
export function dropSleptRemoteMirroredPtyIds(
  environmentId: string,
  worktreeId: string,
  committedPtyIds: readonly string[]
): void {
  if (committedPtyIds.length === 0) {
    return
  }
  const batch = bufferedDropsByEnvironment.get(environmentId)
  if (batch) {
    let slept = batch.get(worktreeId)
    if (!slept) {
      slept = new Set()
      batch.set(worktreeId, slept)
    }
    for (const ptyId of committedPtyIds) {
      slept.add(ptyId)
    }
    return
  }
  applySleptRemoteMirroredPtyDrops(new Map([[worktreeId, new Set(committedPtyIds)]]))
}

/** Remove woken or cancelled PTYs from a pending pre-`ready` drop batch before it flushes. */
export function cancelBufferedSleptRemoteMirroredPtyDrops(
  environmentId: string,
  worktreeId: string,
  ptyIds: readonly string[]
): void {
  const batch = bufferedDropsByEnvironment.get(environmentId)
  const pending = batch?.get(worktreeId)
  if (!pending) {
    return
  }
  for (const ptyId of ptyIds) {
    pending.delete(ptyId)
  }
  if (pending.size === 0) {
    batch!.delete(worktreeId)
  }
}
