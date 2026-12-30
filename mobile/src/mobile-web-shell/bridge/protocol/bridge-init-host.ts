import * as z from 'zod'
import { salvagedOptional } from '../../../../../src/shared/validation/zod-salvage'
import { NODE_PLATFORM_NAMES } from '../../../transport/connection/mobile-runtime-host-platform'
import { BRIDGE_MAX_HOST_FIELD_CHARS } from './bridge-caps'

// Forward only nonsecret host profile fields: web SecureStore is empty, but the bridge already owns credentials/RPC and the page needs host labels to render.
export const BridgeInitHostSchema = z.object({
  pairedPeerFingerprint: salvagedOptional(
    'pairedPeerFingerprint',
    z.string().regex(/^[A-Za-z0-9_-]{43}$/)
  ).optional(),
  id: z.string().min(1).max(BRIDGE_MAX_HOST_FIELD_CHARS),
  name: z.string().min(1).max(BRIDGE_MAX_HOST_FIELD_CHARS),
  // Optional name metadata distinguishes phone overrides from desktop names; salvage unknown platform values so newer shells cannot invalidate the whole init.
  // The outer optional keeps the key optional, rather than requiring a T|undefined property.
  personalName: salvagedOptional(
    'personalName',
    z.string().min(1).max(BRIDGE_MAX_HOST_FIELD_CHARS)
  ).optional(),
  lastKnownMachineName: salvagedOptional(
    'lastKnownMachineName',
    z.string().min(1).max(BRIDGE_MAX_HOST_FIELD_CHARS)
  ).optional(),
  lastKnownHostPlatform: salvagedOptional(
    'lastKnownHostPlatform',
    z.enum(NODE_PLATFORM_NAMES)
  ).optional(),
  endpoint: z.string().min(1).max(BRIDGE_MAX_HOST_FIELD_CHARS),
  lastConnected: z.number().finite()
})

export type BridgeInitHost = z.infer<typeof BridgeInitHostSchema>
