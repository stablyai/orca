import { ORCA_CLOUD_SHARED_HOST_ONE_LINK_FLAG } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import { unshippedTestSwitchOn } from '../../../shared/app-lifecycle/unshipped-test-switch'
import { isActiveCloudFlagOn } from '../../orca-profiles/cloud-auth/active-team-capabilities'

export const SHARED_HOST_ONE_LINK_TEST_SWITCH = 'ORCA_TEST_SHARED_HOST_ONE_LINK'

/** Off until Orca Cloud says on: as the owner, take lanes; as the teammate, use them. */
export function sharedHostOneLinkOn(): boolean {
  return (
    isActiveCloudFlagOn(ORCA_CLOUD_SHARED_HOST_ONE_LINK_FLAG) ||
    unshippedTestSwitchOn(SHARED_HOST_ONE_LINK_TEST_SWITCH)
  )
}
