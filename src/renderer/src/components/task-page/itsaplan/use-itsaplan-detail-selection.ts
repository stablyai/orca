import { useCallback, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ItsaplanIssue } from '#shared/itsaplan/itsaplan-types'

// Drops the session generation, so a host reconnect keeps the open issue and its comment draft.
function runtimeIdentity(contextKey: string | null): string | null {
  return contextKey?.replace(/#\d+$/, '') ?? null
}

/**
 * Why: issue ids are per server, so a detail opened on another instance must not act on this one.
 * Two runtimes can name their own server with the same host-relative URL, so the runtime counts too.
 */
export function useItsaplanDetailSelection(providerRuntimeContextKey: string) {
  const runtimeId = runtimeIdentity(providerRuntimeContextKey)
  const listRuntimeId = useAppStoreKey('itsaplanStatusContextKey', runtimeIdentity)
  const instanceId = useAppStoreKey('itsaplanStatus', (status) => status?.instance?.id ?? null)
  const [selection, setSelection] = useState<{
    issue: ItsaplanIssue
    instanceId: string | null
    runtimeId: string | null
  } | null>(null)
  const openItsaplanDetailPage = useCallback(
    (issue: ItsaplanIssue) => setSelection({ issue, instanceId, runtimeId: listRuntimeId }),
    [instanceId, listRuntimeId]
  )
  const clearItsaplanDetailPage = useCallback(() => setSelection(null), [])
  return {
    selectedItsaplanIssue:
      selection && selection.instanceId === instanceId && selection.runtimeId === runtimeId
        ? selection.issue
        : null,
    openItsaplanDetailPage,
    clearItsaplanDetailPage
  }
}
