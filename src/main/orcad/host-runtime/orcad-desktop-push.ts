import process from 'node:process'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { DesktopPushService } from '../../runtime/push/desktop-push-service'
import { getOrcaPushGatewayUrl } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'

/** Phones register push tokens with this host; the service stops when orcad quits. */
export function startOrcadDesktopPushService(
  runtime: OrcaRuntimeService,
  runtimeRpc: OrcaRuntimeRpcServer
): void {
  const gatewayUrl = getOrcaPushGatewayUrl(process.env, getAppEnvironment().isPackaged())
  if (!gatewayUrl) {
    return
  }
  const pushService = DesktopPushService.create({
    runtime,
    runtimeRpc,
    gatewayUrl
  })
  pushService?.start()
  getAppEnvironment().onWillQuit(() => pushService?.stop())
}
