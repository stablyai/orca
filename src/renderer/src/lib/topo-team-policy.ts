import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isTopoCloudTeamFeatureBlocked,
  type TopoCloudTeamFeatureFlag
} from '../../../shared/topo-profiles/topo-cloud-team-policy'

export function useTopoTeamFeatureBlocked(flag: TopoCloudTeamFeatureFlag): boolean {
  return useAppStoreKey('topoProfileAuthStatus', (topoProfileAuthStatus) =>
    isTopoCloudTeamFeatureBlocked(topoProfileAuthStatus, flag)
  )
}
