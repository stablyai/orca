import { DeviceRegistrySightings } from './device-registry-sightings'
import type { SavedLiveActivity } from '../../../../../shared/notifications/live-activity-contract'

export class DeviceRegistryLiveActivities extends DeviceRegistrySightings {
  setLiveActivities(deviceId: string, liveActivities: SavedLiveActivity[]): boolean {
    return (
      this.getDevice(deviceId)?.scope === 'mobile' &&
      this.replaceRow(deviceId, (device) => ({ ...device, liveActivities }))
    )
  }
}
