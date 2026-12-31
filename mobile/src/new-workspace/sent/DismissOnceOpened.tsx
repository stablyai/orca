import { useEffect } from 'react'
import { useGlobalSearchParams } from 'expo-router'
import { firstParam } from '../../navigation/route-param-reader'
import { dismissOpenedWorkspace, useSentWorkspaces } from './sent-workspaces'

/** A workspace reached another way needs no notice. */
export function DismissOnceOpened() {
  const params = useGlobalSearchParams<{
    hostId?: string
    worktreeId?: string
    executionHost?: string
  }>()
  const hostId = firstParam(params.hostId)
  const worktreeId = firstParam(params.worktreeId)
  const executionHost = firstParam(params.executionHost)
  const sent = useSentWorkspaces()
  useEffect(() => {
    if (hostId && worktreeId) {
      dismissOpenedWorkspace(hostId, worktreeId, executionHost)
    }
  }, [hostId, worktreeId, executionHost, sent])
  return null
}
