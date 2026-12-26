import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'

type KeptWorktrees = Pick<DetectedWorktreeListResult, 'keptWorktreeIds' | 'keptWorktreeIdsByHost'>

/** The kept ids of all hosts, after `hostId` now names `ids`. */
export function replaceKeptWorktreeIdsOfHost(
  current: KeptWorktrees | undefined,
  hostId: ExecutionHostId,
  ids: readonly string[] | null | undefined
): KeptWorktrees {
  const byHost = { ...current?.keptWorktreeIdsByHost }
  if (ids && ids.length > 0) {
    byHost[hostId] = [...ids]
  } else {
    delete byHost[hostId]
  }
  const all = [...new Set(Object.values(byHost).flatMap((hostIds) => hostIds ?? []))]
  return all.length > 0
    ? { keptWorktreeIds: all, keptWorktreeIdsByHost: byHost }
    : { keptWorktreeIds: undefined, keptWorktreeIdsByHost: undefined }
}
