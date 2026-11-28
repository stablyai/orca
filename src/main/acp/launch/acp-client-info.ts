import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { Implementation } from '../generated/acp-protocol.generated'
import type { AcpLaunchSpec } from './acp-launch-contract'

export const ORCA_ACP_CLIENT_INFO: Implementation = { name: 'orca', version: '1' }

export function orcaAcpClientInfo(): Implementation {
  const version = hasAppEnvironment() ? getAppEnvironment().getVersion() : ''
  return version ? { ...ORCA_ACP_CLIENT_INFO, version } : ORCA_ACP_CLIENT_INFO
}

/** The identity initialize sends to a spec's agent. */
export function acpClientInfo(
  spec: Pick<AcpLaunchSpec, 'clientInfo'>,
  fallback: Implementation = ORCA_ACP_CLIENT_INFO
): Implementation {
  return spec.clientInfo?.() ?? fallback
}
