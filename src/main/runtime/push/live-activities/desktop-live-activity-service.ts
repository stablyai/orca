import { HostLiveActivities } from './host-live-activities'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { liveActivityRuntime } from './live-activity-runtime'
import type { DeviceRegistry } from '../../rpc/server/pairing/device-registry'
import type { PushGatewayClient } from '../push-gateway-client'
import type { LiveActivityRegistration } from '../../../../shared/notifications/live-activity-contract'

export abstract class DesktopLiveActivityService {
  protected readonly liveActivities: HostLiveActivities
  protected abstract readonly liveActivityDeliveryEnabled: boolean

  constructor(runtime: OrcaRuntimeService, registry: DeviceRegistry, client: PushGatewayClient) {
    this.liveActivities = new HostLiveActivities(liveActivityRuntime(runtime), registry, client)
  }

  async registerLiveActivity(deviceId: string, input: LiveActivityRegistration) {
    if (!this.liveActivityDeliveryEnabled) {
      return { registered: false }
    }
    return this.liveActivities.register(deviceId, input)
  }

  unregisterLiveActivity(deviceId: string, activityId: string): void {
    this.liveActivities.unregister(deviceId, activityId)
  }

  resolveLiveActivitySession(deviceId: string, activityId: string, sessionId: string) {
    return this.liveActivities.resolveSession(deviceId, activityId, sessionId)
  }
}
