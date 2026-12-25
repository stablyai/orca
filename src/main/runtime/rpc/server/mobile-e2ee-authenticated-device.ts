import type { DevicePrincipal } from './pairing/device-principal'
import type { BotShareGrant } from './pairing/bot-share-device-store'
import type { TeammateViewAuth } from '../../../../shared/remote-runtime/pairing/teammate-view-auth'
import type { DeviceEntry } from './pairing/device-entry'

export type E2EEAuthenticatedDevice = DevicePrincipal & {
  pairingReach?: DeviceEntry['pairingReach']
  // Absent for a keyed row, which never presented a bearer.
  deviceToken?: string
  // A teammate's share device: it reaches this one bot's chats and nothing else.
  botShare?: BotShareGrant
  // A connection acting in a teammate's workspace (teammate-view-auth.ts).
  teammateView?: TeammateViewAuth
  // A phone paired through another computer: it never names a teammate's workspace.
  parentDeviceId?: string
}
