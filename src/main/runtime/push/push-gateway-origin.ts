import { cleanCloudServiceOrigin } from '../../../shared/network/cloud-service-url'
import { ORCA_HOSTED_CLOUD_CONFIGURED } from '../../../shared/orca-cloud-policy'

export function resolvePushGatewayOrigin(env: NodeJS.ProcessEnv, packaged: boolean): string | null {
  if (!ORCA_HOSTED_CLOUD_CONFIGURED) {
    return null
  }
  return cleanCloudServiceOrigin(env.ORCA_PUSH_GATEWAY_URL, !packaged) ?? 'https://push.onorca.dev'
}
