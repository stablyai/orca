import { useAppStoreKey } from '@/store/use-app-store-keys'
import '../../../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { resolveBrowserPagePartition } from '../browser-page-partition'

export function useBrowserPageWebviewPartition({
  sessionProfileId,
  sessionPartition
}: {
  sessionProfileId: string | null
  sessionPartition: string | null
}): string {
  // Why the local list first: this webview renders here, while Settings may be showing a paired host's profiles.
  const localProfiles = useAppStoreKey(
    'browserSessionProfilesByHostId',
    (byId) => byId[LOCAL_EXECUTION_HOST_ID]
  )
  const mirroredProfiles = useAppStoreKey('browserSessionProfiles')
  const activeOrcaProfileId = useAppStoreKey('activeOrcaProfileId')
  return resolveBrowserPagePartition({
    sessionProfileId,
    sessionPartition,
    localProfiles,
    mirroredProfiles,
    activeOrcaProfileId
  })
}
