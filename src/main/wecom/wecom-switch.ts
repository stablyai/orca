// WeCom is on by default, signed in or not. Set ORCA_WECOM_CONNECTOR=0 (or false) locally,
// or let Orca Cloud send bots.wecomConnector=false for a signed-in account to turn it off.
import { ORCA_CLOUD_WECOM_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import {
  isActiveCloudFlagOff,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'

export const WECOM_CONNECTOR_ENV = 'ORCA_WECOM_CONNECTOR'

export function isWeComConnectorEnabled(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  const raw = env[WECOM_CONNECTOR_ENV]?.trim().toLowerCase()
  return raw !== '0' && raw !== 'false' && !isActiveCloudFlagOff(ORCA_CLOUD_WECOM_CONNECTOR_FLAG)
}

export function weComConnectorOn(): boolean {
  return isWeComConnectorEnabled()
}

export function onWeComConnectorSwitched(listener: (on: boolean) => void): () => void {
  let on = weComConnectorOn()
  return onTeamCapabilitiesInvalidated(() => {
    const next = weComConnectorOn()
    if (next !== on) {
      on = next
      listener(on)
    }
  })
}
