import { ORCA_CLOUD_DINGTALK_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import {
  isActiveCloudFlagOff,
  isActiveCloudFlagOn,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'

const DEFAULT_ON = false

export function dingTalkConnectorOn(): boolean {
  const flag = ORCA_CLOUD_DINGTALK_CONNECTOR_FLAG
  return (
    !isActiveCloudFlagOff(flag) &&
    (DEFAULT_ON || process.env.ORCA_DINGTALK_CONNECTOR === '1' || isActiveCloudFlagOn(flag))
  )
}

export function onDingTalkConnectorSwitched(listener: (on: boolean) => void): () => void {
  let on = dingTalkConnectorOn()
  return onTeamCapabilitiesInvalidated(() => {
    const next = dingTalkConnectorOn()
    if (next !== on) {
      on = next
      listener(on)
    }
  })
}
