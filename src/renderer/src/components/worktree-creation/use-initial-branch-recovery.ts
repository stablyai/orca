import { useCallback, useEffect, useRef, useState } from 'react'
import { createInitialBranchAndRetryWorktreeCreation } from '@/lib/workspace/creation/worktree-creation-flow'
import type { PendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import { runtimeEnvironmentSupportsCapabilities } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import { WORKTREE_CREATE_INITIAL_BRANCH_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'

const SPINNER_DELAY_MS = 200

export type InitialBranchRecovery = {
  available: boolean
  branchName?: string
  creating: boolean
  showSpinner: boolean
  onCreateInitialBranch: () => void
}

export function useInitialBranchRecovery(
  creationId: string,
  entry: PendingWorktreeCreation | undefined,
  disabled: boolean
): InitialBranchRecovery {
  const recovery =
    entry?.status === 'error' && !disabled && entry.errorRecovery?.kind === 'create-initial-branch'
      ? entry.errorRecovery
      : null
  const repoId = entry?.request.repoId
  const hostId = entry?.request.workspaceRunContext?.hostId ?? entry?.request.executionHostId

  const [creatingFor, setCreatingFor] = useState<string | null>(null)
  const [spinnerFor, setSpinnerFor] = useState<string | null>(null)
  const [remoteSupport, setRemoteSupport] = useState<{
    environmentId: string
    supported: boolean
  } | null>(null)
  const inFlightRef = useRef(false)

  const creating = creatingFor === creationId
  const showSpinner = creating && spinnerFor === creationId

  // Resolve target host only while an unborn-repo recovery is shown; keep the happy path free of reads.
  const target =
    recovery && repoId
      ? hostId
        ? (runtimeRpcTargetForAuthorityKey(hostId) ?? { kind: 'local' as const })
        : runtimeTargetForRepoOwner(useAppStore.getState(), repoId)
      : null
  const remoteEnvironmentId = target?.kind === 'environment' ? target.environmentId : null

  useEffect(() => {
    if (!remoteEnvironmentId) {
      return
    }
    let active = true
    void runtimeEnvironmentSupportsCapabilities(
      remoteEnvironmentId,
      [WORKTREE_CREATE_INITIAL_BRANCH_RUNTIME_CAPABILITY],
      undefined,
      [WORKTREE_CREATE_INITIAL_BRANCH_RUNTIME_CAPABILITY]
    )
      .then(([supported]) => {
        if (active) {
          setRemoteSupport({ environmentId: remoteEnvironmentId, supported: Boolean(supported) })
        }
      })
      .catch(() => {
        if (active) {
          setRemoteSupport({ environmentId: remoteEnvironmentId, supported: false })
        }
      })
    return () => {
      active = false
    }
  }, [remoteEnvironmentId])

  useEffect(() => {
    if (!creating) {
      return
    }
    const timer = window.setTimeout(() => {
      setSpinnerFor(creationId)
    }, SPINNER_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [creating, creationId])

  const onCreateInitialBranch = useCallback(() => {
    if (inFlightRef.current) {
      return
    }
    inFlightRef.current = true
    setCreatingFor(creationId)
    setSpinnerFor(null)
    void createInitialBranchAndRetryWorktreeCreation(creationId).finally(() => {
      inFlightRef.current = false
      setCreatingFor((current) => (current === creationId ? null : current))
      setSpinnerFor((current) => (current === creationId ? null : current))
    })
  }, [creationId])

  const available =
    recovery !== null &&
    (remoteEnvironmentId !== null
      ? remoteSupport?.environmentId === remoteEnvironmentId && remoteSupport.supported
      : target?.kind === 'local' &&
        typeof window.api?.worktrees?.createInitialBranch === 'function')

  return {
    available,
    branchName: recovery?.branchName,
    creating,
    showSpinner,
    onCreateInitialBranch
  }
}
