import process from 'node:process'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { ExecutionHostPushCoverage } from '../../runtime/push/push-burst-slots'
import { DesktopPushService } from '../../runtime/push/desktop-push-service'
import { resolvePushGatewayOrigin } from '../../runtime/push/push-gateway-origin'
import { livePushTargets } from '../../runtime/push/push-target-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'

type OrcadDesktopPushOptions = {
  /** Forward saved servers' notifications on headless orcad; desktop mirrors them via its renderer. */
  forwardSavedServerNotifications?: boolean
  userDataPath?: string
}

const lazyExecutionHostPushCoverage: ExecutionHostPushCoverage = {
  ask: async (executionHost, request) => {
    const { executionHostPushCoverage } =
      await import('../../notifications/execution-host-push-coverage')
    return executionHostPushCoverage.ask(executionHost, request)
  }
}

/** Phones register push tokens with this host; the service stops when orcad quits. */
export function startOrcadDesktopPushService(
  runtime: OrcaRuntimeService,
  runtimeRpc: OrcaRuntimeRpcServer,
  coverage?: ExecutionHostPushCoverage,
  options?: OrcadDesktopPushOptions
): () => void {
  const pushService = DesktopPushService.create({
    runtime,
    runtimeRpc,
    coverage:
      coverage ??
      (options?.forwardSavedServerNotifications ? lazyExecutionHostPushCoverage : undefined),
    gatewayUrl: resolvePushGatewayOrigin(process.env, getAppEnvironment().isPackaged())
  })
  pushService?.start()

  let stopped = false
  let forwarderLoading = false
  let stopForwarder: (() => void) | null = null
  let stopPushTrigger: (() => void) | null = null

  if (options?.forwardSavedServerNotifications && pushService) {
    const registry = runtimeRpc.getDeviceRegistry()
    if (registry) {
      const userDataPath = options.userDataPath ?? getAppEnvironment().getPath('userData')
      const ensureForwarder = (): void => {
        if (
          stopped ||
          forwarderLoading ||
          stopForwarder ||
          livePushTargets(registry.listDevices(), Date.now()).length === 0
        ) {
          return
        }
        forwarderLoading = true
        stopPushTrigger?.()
        stopPushTrigger = null
        void import('./orcad-server-notification-forwarder')
          .then(({ OrcadServerNotificationForwarder }) => {
            if (stopped) {
              return
            }
            const forwarder = new OrcadServerNotificationForwarder({
              userDataPath,
              mobileNotifications: runtime.parts.events.mobileNotifications,
              registry,
              selfPublicKeyB64: runtimeRpc.getE2EEPublicKey()
            })
            stopForwarder = () => forwarder.stop()
            forwarder.start()
          })
          .catch((error: unknown) => {
            forwarderLoading = false
            if (!stopped && !stopPushTrigger) {
              stopPushTrigger = registry.onPushRegistrationsChanged(ensureForwarder)
            }
            console.warn(
              '[notifications] Failed to start saved server notification forwarder:',
              error
            )
          })
      }
      stopPushTrigger = registry.onPushRegistrationsChanged(ensureForwarder)
      ensureForwarder()
    }
  }

  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    stopPushTrigger?.()
    stopPushTrigger = null
    stopForwarder?.()
    stopForwarder = null
    pushService?.stop()
  }
  getAppEnvironment().onWillQuit(stop)
  return stop
}
