import { useEffect, useMemo, useState } from 'react'
import { watchRuntimeRepoBaseRefDefault } from '@/runtime/source-control/references/runtime-repo-client'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export function useSourceControlBaseRefDefault({
  activeRepoConnectionId,
  activeRepoExecutionHostId,
  activeRepoId,
  isBranchVisible,
  isFolder
}: {
  activeRepoConnectionId: string | null
  activeRepoExecutionHostId: ExecutionHostId | null
  activeRepoId: string | null
  isBranchVisible: boolean
  isFolder: boolean
}): string | null | undefined {
  // Key by owner, not visibility: hiding the panel must keep the base a running Create PR checks against.
  const owner = useMemo(
    () =>
      activeRepoId && activeRepoExecutionHostId
        ? {
            repoId: activeRepoId,
            hostId: activeRepoExecutionHostId,
            connectionId: activeRepoConnectionId
          }
        : null,
    [activeRepoConnectionId, activeRepoExecutionHostId, activeRepoId]
  )
  const [result, setResult] = useState<{ owner: typeof owner; ref: string | null } | null>(null)
  useEffect(() => {
    if (!isBranchVisible || isFolder || !owner) {
      return
    }
    return watchRuntimeRepoBaseRefDefault(owner.hostId, owner.repoId, {
      onResult: ({ defaultBaseRef }) => setResult({ owner, ref: defaultBaseRef }),
      onError: (err) => {
        console.error('[SourceControl] getBaseRefDefault failed', err)
        setResult({ owner, ref: null })
      }
    })
  }, [isBranchVisible, isFolder, owner])
  // undefined while resolving, null when the lookup finished without a base.
  return result?.owner === owner ? result.ref : undefined
}
