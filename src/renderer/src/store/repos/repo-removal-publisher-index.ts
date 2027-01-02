import type { AppState } from '../types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../workspaces/catalog/workspace-record-fields'

export type PurgePublisher = {
  id: string
  hostId?: ExecutionHostId
  runtimeOwnerEnvironmentId?: string
}

const indexes = new WeakMap<readonly PurgePublisher[], Map<string, PurgePublisher[]>>()

function publishersIn(rows: readonly PurgePublisher[] | undefined, id: string) {
  if (!rows) {
    return undefined
  }
  let index = indexes.get(rows)
  if (!index) {
    index = new Map()
    for (const row of rows) {
      const sameId = index.get(row.id)
      if (sameId) {
        sameId.push(row)
      } else {
        index.set(row.id, [row])
      }
    }
    indexes.set(rows, index)
  }
  return index.get(id)
}

type PublisherState = Pick<AppState, 'worktreesByRepo' | 'detectedWorktreesByRepo'>

/** Ordered publications stay repo-scoped; exact host lookup retains the first tracked row. */
export function worktreePurgePublishers(state: PublisherState, worktreeId: string) {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const tracked = publishersIn(selectWorktreesByRepo(state)[repoId], worktreeId)
  const detected = publishersIn(selectDetectedWorktreesByRepo(state)[repoId]?.worktrees, worktreeId)
  return {
    rows: () => [...(tracked ?? []), ...(detected ?? [])],
    firstForHost: (hostId: ExecutionHostId) =>
      tracked?.find((row) => row.hostId === hostId) ??
      detected?.find((row) => row.hostId === hostId)
  }
}
