import { useMemo } from 'react'
import { createConnectionIdForFileSelector } from '@/lib/workspace/ownership/connection-owner-resolution'
import { useFileOwnerRuntimeTarget } from '@/runtime/rpc/targets/use-worktree-runtime-target'
import { useAppStore } from '@/store/index'
import type { LocalImageRuntimeContext } from '../../document-images/useLocalImageSrc'

/** Owner of the images a document references: its SSH connection and the runtime that reads them.
 *  With no worktree root the context is undefined, as the .md preview has always had it. */
export function useDocumentImageRuntimeContext({
  filePath,
  worktreeId,
  worktreeRoot,
  runtimeEnvironmentId,
  externalSshTargetId
}: {
  filePath: string
  worktreeId: string | null
  worktreeRoot: string | null
  runtimeEnvironmentId: string | null | undefined
  externalSshTargetId: string | undefined
}): {
  connectionId: string | null | undefined
  runtimeContext: LocalImageRuntimeContext | null | undefined
} {
  const runtimeOwnerId = runtimeEnvironmentId?.trim()
  const connectionIdSelector = useMemo(
    () =>
      createConnectionIdForFileSelector(worktreeId, filePath, {
        skip: Boolean(runtimeOwnerId)
      }),
    [filePath, runtimeOwnerId, worktreeId]
  )
  const connectionId = useAppStore(connectionIdSelector)
  const runtimeTarget = useFileOwnerRuntimeTarget(worktreeId, runtimeEnvironmentId)
  const ownerUnresolved = !runtimeOwnerId && connectionId === undefined
  const isRemoteOwned = Boolean(
    runtimeOwnerId || externalSshTargetId || connectionId || runtimeTarget?.kind === 'environment'
  )
  const runtimeContext = useMemo(() => {
    // Why null, not undefined: undefined reads as a plain local file on this client's disk.
    if (runtimeTarget === null) {
      return null
    }
    if (worktreeId && worktreeRoot) {
      return {
        target: runtimeTarget,
        worktreeId,
        worktreePath: worktreeRoot,
        connectionId,
        expectedExternalSshTargetId: externalSshTargetId
      }
    }
    if (ownerUnresolved) {
      return null
    }
    if (!worktreeId) {
      return isRemoteOwned ? null : undefined
    }
    return isRemoteOwned
      ? {
          target: runtimeTarget,
          worktreeId,
          worktreePath: null,
          connectionId,
          expectedExternalSshTargetId: externalSshTargetId
        }
      : undefined
  }, [
    runtimeTarget,
    connectionId,
    externalSshTargetId,
    isRemoteOwned,
    ownerUnresolved,
    worktreeId,
    worktreeRoot
  ])
  return { connectionId, runtimeContext }
}
