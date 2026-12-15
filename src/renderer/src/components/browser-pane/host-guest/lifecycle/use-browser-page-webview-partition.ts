import { useAppStoreKey } from '@/store/use-app-store-keys'
import '../../../../../../shared/topo-profiles/constants'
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
  const activeTopoProfileId = useAppStoreKey('activeTopoProfileId')
  return resolveBrowserPagePartition({
    sessionProfileId,
    sessionPartition,
    localProfiles,
    mirroredProfiles,
    activeTopoProfileId
  })
}
