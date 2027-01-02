import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AddRepoDialogStep } from '../dialog/add-repo-dialog-types'
import type { GitAvailability } from './create-project-defaults'
import { rejectAfterTimeout } from './reject-after-timeout'

const LOCAL_GIT_AVAILABILITY_TIMEOUT_MS = 1500
const RUNTIME_GIT_AVAILABILITY_TIMEOUT_MS = 3000

/** Whether the chosen host has Git, asked each time the create step or the host changes. */
export function useCreateGitAvailability(
  step: AddRepoDialogStep,
  activeRuntimeEnvironmentId: string | null | undefined
) {
  const [createGitAvailability, setCreateGitAvailability] = useState<GitAvailability>('unknown')
  const probeGenRef = useRef(0)
  const resetCreateGitAvailability = useCallback(() => {
    probeGenRef.current++
    setCreateGitAvailability('unknown')
  }, [])

  useEffect(() => {
    if (step !== 'create') {
      return
    }
    const runtimeEnvironmentId = activeRuntimeEnvironmentId?.trim()
    const gen = ++probeGenRef.current
    setCreateGitAvailability('checking')
    const probe = runtimeEnvironmentId
      ? callRuntimeRpc(
          { kind: 'environment', environmentId: runtimeEnvironmentId },
          'repo.gitAvailable',
          undefined,
          { timeoutMs: RUNTIME_GIT_AVAILABILITY_TIMEOUT_MS }
        ).then((result) => result.available)
      : window.api.repos.isGitAvailable()
    const timeoutMs = runtimeEnvironmentId
      ? RUNTIME_GIT_AVAILABILITY_TIMEOUT_MS
      : LOCAL_GIT_AVAILABILITY_TIMEOUT_MS

    void rejectAfterTimeout(probe, timeoutMs)
      .then((available) => {
        if (gen !== probeGenRef.current) {
          return
        }
        setCreateGitAvailability(available ? 'available' : 'unavailable')
      })
      .catch(() => {
        if (gen !== probeGenRef.current) {
          return
        }
        setCreateGitAvailability('unknown')
      })
  }, [activeRuntimeEnvironmentId, step])

  return { createGitAvailability, resetCreateGitAvailability }
}
