import type { DevicePrincipal } from './pairing/device-principal'
import type { BotShareGrant } from './pairing/bot-share-device-store'
import type { TeammateViewAuth } from '../../../../shared/remote-runtime/pairing/teammate-view-auth'

export type E2EEAuthenticatedDevice = DevicePrincipal & {
  // Absent for a keyed row, which never presented a bearer.
  deviceToken?: string
  // A teammate's share device: it reaches this one bot's chats and nothing else.
  botShare?: BotShareGrant
  // A share device's connection acting in another teammate's workspace (teammate-view-auth.ts).
  teammateView?: TeammateViewAuth
}
