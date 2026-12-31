import { useCallback, useState } from 'react'
import { isLostWrite } from '../../query/offline-refusal'
import type { MobileGitStatusHostPayload } from '../git/git-status-reply-schema'
import { branchShowsDone } from './branch-work'

/** A Push, Pull or Sync that lost its answer says it may have gone through. Once the branch, read again, shows
 *  it did, the line goes. Give what this returns every action's error, or null, with its action. */
export function useLostBranchWork(
  status: MobileGitStatusHostPayload | null,
  statusReadAt: number,
  setError: (next: null) => void
): (error: string | null, action: string | null) => void {
  const [lost, setLost] = useState<{ action: string; at: number } | null>(null)
  const upstream = status?.upstreamStatus
  if (lost && upstream && statusReadAt > lost.at && branchShowsDone(lost.action, upstream)) {
    setLost(null)
    setError(null)
  }
  return useCallback(
    (error, action) =>
      setLost(error && action && isLostWrite(error) ? { action, at: Date.now() } : null),
    []
  )
}
