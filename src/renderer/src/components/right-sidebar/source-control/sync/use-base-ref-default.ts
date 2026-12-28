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
  // Key the lookup by its owner so a repo switch can't render with the previous default.
  const lookup = useMemo(
    () =>
      isBranchVisible && activeRepoId && activeRepoExecutionHostId && !isFolder
        ? {
            repoId: activeRepoId,
            hostId: activeRepoExecutionHostId,
            connectionId: activeRepoConnectionId
          }
        : null,
    [activeRepoConnectionId, activeRepoExecutionHostId, activeRepoId, isBranchVisible, isFolder]
  )
  const [result, setResult] = useState<{ lookup: typeof lookup; ref: string | null } | null>(null)
  useEffect(() => {
    if (!lookup) {
      return
    }
    return watchRuntimeRepoBaseRefDefault(lookup.hostId, lookup.repoId, {
      onResult: ({ defaultBaseRef }) => setResult({ lookup, ref: defaultBaseRef }),
      onError: (err) => {
        console.error('[SourceControl] getBaseRefDefault failed', err)
        setResult({ lookup, ref: null })
      }
    })
  }, [lookup])
  // undefined while resolving, null when the lookup finished without a base.
  return result?.lookup === lookup ? result.ref : undefined
}
