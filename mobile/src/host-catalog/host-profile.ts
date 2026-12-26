import { z } from 'zod'
import type { HostAddress } from './host-addresses'
import {
  MobileRelayEndpointSchema,
  type MobileRelayEndpoint
} from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { NODE_PLATFORM_NAMES } from '../transport/connection/mobile-runtime-host-platform'
import { salvagedOptional } from '../../../src/shared/validation/zod-salvage'
import type { HostMachine } from '../../../src/shared/execution-host/host-machine-line'
import { HostMachineSchema } from '../transport/hosts/host-status-reply-schema'

export type HostProfile = {
  id: string
  // Resolved display name; an OS-only desktop report preserves the last adopted name.
  name: string
  // This phone’s rename overrides the desktop’s machine name.
  personalName?: string
  // Last desktop-reported name, retained offline and across restarts.
  lastKnownMachineName?: string
  lastKnownHostPlatform?: NodeJS.Platform
  lastKnownHostMachine?: HostMachine
  // Last verified store identity from status.get, retained offline across restarts.
  lastKnownInstallationId?: string
  endpoint: string
  /**
   * Who chose `endpoint`: 'host' after the desktop lists it or the user opts into updates. It may follow
   * the desktop when that address goes away; 'manual' after Edit Host, never rewritten. Absent means not
   * yet seen in the desktop's list (pairing, or a row from before origins), so a tunnel is never followed.
   */
  directEndpointOrigin?: HostDirectEndpointOrigin
  addresses?: HostAddress[]
  deviceToken: string
  publicKeyB64: string
  lastConnected: number
  /** The phone's sign-in that brought this computer; it is there only with that one. Absent when paired by code. */
  openedBy?: string
  /** Relay routing, joined from the overlay; only `setRelayRouting` and pairing write it. */
  relay?: MobileRelayEndpoint
}

export type HostDirectEndpointOrigin = 'host' | 'manual'

export type HostCredentialStatus = 'ready' | 'temporarily-unavailable' | 'missing'

export type HostCatalogEntry = Omit<HostProfile, 'deviceToken'> & {
  credentialStatus: HostCredentialStatus
  profile: HostProfile | null
}

// Salvage unknown/empty platform values independently so persisting them cannot drop the paired host.
// Keep outer optional() so the inferred key remains optional.
const hostNameIdentityFields = {
  personalName: salvagedOptional('personalName', z.string().min(1)).optional(),
  lastKnownMachineName: salvagedOptional('lastKnownMachineName', z.string().min(1)).optional(),
  lastKnownHostPlatform: salvagedOptional(
    'lastKnownHostPlatform',
    z.enum(NODE_PLATFORM_NAMES)
  ).optional(),
  lastKnownHostMachine: salvagedOptional('lastKnownHostMachine', HostMachineSchema).optional(),
  lastKnownInstallationId: salvagedOptional('lastKnownInstallationId', z.string().min(1)).optional()
}
const addressHistoryField = salvagedOptional(
  'addresses',
  z.array(
    z.object({
      address: z.string().regex(/^wss?:\/\/[^/?#@]+:\d+$/),
      lastConnected: z.number().int().nonnegative().max(8_640_000_000_000_000).nullable(),
      pinned: z.boolean()
    })
  )
).optional()
const directEndpointOriginField = salvagedOptional(
  'directEndpointOrigin',
  z.enum(['host', 'manual'])
).optional()

const openedByField = salvagedOptional('openedBy', z.string().min(1)).optional()

export const HostProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  ...hostNameIdentityFields,
  endpoint: z.string().min(1),
  directEndpointOrigin: directEndpointOriginField,
  addresses: addressHistoryField,
  deviceToken: z.string().min(1),
  publicKeyB64: z.string().min(1),
  lastConnected: z.number().finite(),
  openedBy: openedByField,
  relay: MobileRelayEndpointSchema.optional()
})

// Never persist deviceToken in AsyncStorage; join it from Keychain when loading the host.
export const StoredHostProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  ...hostNameIdentityFields,
  endpoint: z.string().min(1),
  directEndpointOrigin: directEndpointOriginField,
  addresses: addressHistoryField,
  publicKeyB64: z.string().min(1),
  lastConnected: z.number().finite(),
  openedBy: openedByField
})

export type StoredHostProfile = z.infer<typeof StoredHostProfileSchema>
