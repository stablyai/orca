import { useCallback, useState } from 'react'
import type { MobileGitStatusHostPayload } from '../git/git-status-reply-schema'
import { branchShowsDone } from './branch-work'

/** A Push, Pull or Sync that lost its answer says it may have gone through. Once the same branch, read again,
 *  shows it did, the line goes. Give what this returns the lost action, or null with any other error. */
export function useLostBranchWork(
  status: MobileGitStatusHostPayload | null,
  statusReadAt: number,
  setError: (next: null) => void
): (action: string | null) => void {
  const [lost, setLost] = useState<{ action: string; branch?: string; at: number } | null>(null)
  if (
    lost &&
    status?.branch === lost.branch &&
    statusReadAt > lost.at &&
    branchShowsDone(lost.action, status)
  ) {
    setLost(null)
    setError(null)
  }
  return useCallback(
    (action) =>
      setLost(
        // A branch that looked done before the action can't say whether it ran.
        action && !branchShowsDone(action, status)
          ? { action, branch: status?.branch, at: Date.now() }
          : null
      ),
    [status]
  )
}
