import { useCallback, useSyncExternalStore } from 'react'
import {
  readOwnerAccounts,
  subscribeOwnerAccounts
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export function useRemoteClaudeAccounts(target: RuntimeClientTarget) {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const subscribe = useCallback(
    (listener: () => void) =>
      environmentId ? subscribeOwnerAccounts(environmentId, listener) : () => {},
    [environmentId]
  )
  const read = useCallback(
    () => (environmentId ? (readOwnerAccounts(environmentId)?.snapshot?.claude ?? null) : null),
    [environmentId]
  )
  return useSyncExternalStore(subscribe, read, read)
}
