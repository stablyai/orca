// Whether this account shares agents with teammates: Orca Cloud's per-account switch, read from the
// signed-in session (its last saved copy at launch, so nothing pops in late). Off, before sign-in
// loads, signed out or offline with no saved session: nothing of sharing shows or runs, and what
// is stored stays as it was. A dev build may force it on for rigs and tests.
import { ORCA_CLOUD_TEAM_SHARING_FLAG } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import { isRemoteAccessDisabledByPolicy } from '../../../shared/remote-runtime/remote-access-policy'
import { unshippedTestSwitchOn } from '../../../shared/app-lifecycle/unshipped-test-switch'
import {
  isActiveCloudFlagOn,
  onTeamCapabilitiesInvalidated
} from '../../orca-profiles/cloud-auth/active-team-capabilities'

const TEAM_SHARING_TEST_SWITCH = 'ORCA_TEST_TEAM_SHARING'

export function teamSharingOn(): boolean {
  // Teammates reach a shared agent only through Relay.
  return (
    !isRemoteAccessDisabledByPolicy() &&
    (isActiveCloudFlagOn(ORCA_CLOUD_TEAM_SHARING_FLAG) || teamSharingForcedForRigs())
  )
}

/** A dev build's forced switch: a rig has no Orca Cloud to answer that it takes shares. */
export function teamSharingForcedForRigs(): boolean {
  return unshippedTestSwitchOn(TEAM_SHARING_TEST_SWITCH)
}

/** Calls `listener` each time sharing turns on or off, live. */
export function onTeamSharingSwitched(listener: (on: boolean) => void): () => void {
  let on = teamSharingOn()
  return onTeamCapabilitiesInvalidated(() => {
    const next = teamSharingOn()
    if (next !== on) {
      on = next
      listener(on)
    }
  })
}
