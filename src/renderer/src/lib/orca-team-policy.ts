import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isOrcaCloudTeamFeatureBlocked,
  type OrcaCloudTeamFeatureFlag
} from '../../../shared/orca-profiles/orca-cloud-team-policy'

export function useOrcaTeamFeatureBlocked(flag: OrcaCloudTeamFeatureFlag): boolean {
  return useAppStoreKey('orcaProfileAuthStatus', (orcaProfileAuthStatus) =>
    isOrcaCloudTeamFeatureBlocked(orcaProfileAuthStatus, flag)
  )
}
