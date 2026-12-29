import { useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { sameExecutionHostId } from '@/lib/workspace/creation/project-host-workspace-target-legacy'

/** Null while the host is not known yet. */
export type RepoOnHost = { repoId: string; hostId: ExecutionHostId | null }

/** Hosts can share a repo id, so what belongs to a repo is only valid together with its host. */
export function isSameRepoOnHost(a: RepoOnHost, b: RepoOnHost): boolean {
  return (
    a.repoId === b.repoId && (!a.hostId || !b.hostId || sameExecutionHostId(a.hostId, b.hostId))
  )
}

/** Whether a reopened form still is on the repo its choices were made for; once left, they are gone. */
export function useIsRestoredTarget(restored: RepoOnHost | null, current: RepoOnHost): boolean {
  const [left, setLeft] = useState(false)
  if (!restored || left) {
    return false
  }
  if (current.repoId && !isSameRepoOnHost(restored, current)) {
    setLeft(true)
    return false
  }
  return true
}
