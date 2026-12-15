<<<<<<< HEAD
// Per-account Topo Cloud allowlist gate for the Feishu/Lark connector. Off before sign-in loads,
// while signed out, or when absent from capabilities; a dev build may force it on for tests/rigs.
import { TOPO_CLOUD_LARK_CONNECTOR_FLAG } from '../../shared/topo-profiles/topo-cloud-capabilities'
import { unshippedTestSwitchOn } from '../../shared/app-lifecycle/unshipped-test-switch'
=======
// Feishu/Lark is on by default, signed in or not. Orca Cloud can still turn it off for an account
// by sending the flag as false, so the connector can be switched off without a release.
import { ORCA_CLOUD_LARK_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import {
  isActiveCloudFlagOff,
  onTeamCapabilitiesInvalidated
} from '../topo-profiles/cloud-auth/active-team-capabilities'

<<<<<<< HEAD
const LARK_CONNECTOR_TEST_SWITCH = 'TOPO_TEST_LARK_CONNECTOR'

export function larkConnectorOn(): boolean {
  return isActiveCloudFlagOn(TOPO_CLOUD_LARK_CONNECTOR_FLAG) || larkConnectorForcedForRigs()
}

export function larkConnectorForcedForRigs(): boolean {
  return unshippedTestSwitchOn(LARK_CONNECTOR_TEST_SWITCH)
=======
export function larkConnectorOn(): boolean {
  return !isActiveCloudFlagOff(ORCA_CLOUD_LARK_CONNECTOR_FLAG)
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
}

export function onLarkConnectorSwitched(listener: (on: boolean) => void): () => void {
  let on = larkConnectorOn()
  return onTeamCapabilitiesInvalidated(() => {
    const next = larkConnectorOn()
    if (next !== on) {
      on = next
      listener(on)
    }
  })
}
