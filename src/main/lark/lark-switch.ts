// Per-account Topo Cloud allowlist gate for the Feishu/Lark connector. Off before sign-in loads,
// while signed out, or when absent from capabilities; a dev build may force it on for tests/rigs.
import { TOPO_CLOUD_LARK_CONNECTOR_FLAG } from '../../shared/topo-profiles/topo-cloud-capabilities'
import { unshippedTestSwitchOn } from '../../shared/app-lifecycle/unshipped-test-switch'
import {
  isActiveCloudFlagOn,
  onTeamCapabilitiesInvalidated
} from '../topo-profiles/cloud-auth/active-team-capabilities'

const LARK_CONNECTOR_TEST_SWITCH = 'TOPO_TEST_LARK_CONNECTOR'

export function larkConnectorOn(): boolean {
  return isActiveCloudFlagOn(TOPO_CLOUD_LARK_CONNECTOR_FLAG) || larkConnectorForcedForRigs()
}

export function larkConnectorForcedForRigs(): boolean {
  return unshippedTestSwitchOn(LARK_CONNECTOR_TEST_SWITCH)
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
