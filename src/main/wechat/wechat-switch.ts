// WeChat iLink is on by default, signed in or not. Orca Cloud can still turn it off for an account
// by sending the flag as false, so the connector can be switched off without a release.
import { ORCA_CLOUD_WECHAT_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import {
  isActiveCloudFlagOff,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'

export function wechatConnectorOn(): boolean {
  return !isActiveCloudFlagOff(ORCA_CLOUD_WECHAT_CONNECTOR_FLAG)
}

export function onWechatConnectorSwitched(listener: (on: boolean) => void): () => void {
  let on = wechatConnectorOn()
  return onTeamCapabilitiesInvalidated(() => {
    const next = wechatConnectorOn()
    if (next !== on) {
      on = next
      listener(on)
    }
  })
}
