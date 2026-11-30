import { useMemo } from 'react'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  hasRemoteServerUpdateActionPhase,
  withdrawnRemoteServerUpdateKey
} from '@/store/slices/runtime-host-updates/remote-server-update-eligibility'

const selectWithdrawnKey = (state: AppState, statuses: RuntimeStatuses): string =>
  withdrawnRemoteServerUpdateKey(state.remoteServerUpdates, statuses)

/** isRemoteServerUpdateActionable for components; re-renders only when the withdrawn set changes. */
export function useRemoteServerUpdateActionable(): (
  entry: RemoteServerUpdateEntry | undefined
) => boolean {
  const key = useAppStoreWithHostStatuses(selectWithdrawnKey)
  return useMemo(() => {
    const withdrawn = new Set(key.split('\n'))
    return (entry) =>
      entry !== undefined &&
      hasRemoteServerUpdateActionPhase(entry) &&
      !withdrawn.has(entry.environmentId)
  }, [key])
}

/** Whether a server's pairing was revoked, replaced, or retired and needs re-pairing. */
export function useRemoteServerUpdateWithdrawn(): (
  entry: RemoteServerUpdateEntry | undefined
) => boolean {
  const key = useAppStoreWithHostStatuses(selectWithdrawnKey)
  return useMemo(() => {
    const withdrawn = new Set(key.split('\n'))
    return (entry) => entry !== undefined && withdrawn.has(entry.environmentId)
  }, [key])
}
