import { useCallback, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ItsaplanIssue } from '../../../../../shared/itsaplan/itsaplan-types'

/** Why: issue ids are per server, so a detail opened on another instance must not act on this one. */
export function useItsaplanDetailSelection() {
  const instanceId = useAppStoreKey('itsaplanStatus', (status) => status?.instance?.id ?? null)
  const [selection, setSelection] = useState<{
    issue: ItsaplanIssue
    instanceId: string | null
  } | null>(null)
  const openItsaplanDetailPage = useCallback(
    (issue: ItsaplanIssue) => setSelection({ issue, instanceId }),
    [instanceId]
  )
  const clearItsaplanDetailPage = useCallback(() => setSelection(null), [])
  return {
    selectedItsaplanIssue:
      selection && selection.instanceId === instanceId ? selection.issue : null,
    openItsaplanDetailPage,
    clearItsaplanDetailPage
  }
}
