import * as z from 'zod'
import { salvagedOptional } from '../../../../../src/shared/validation/zod-salvage'
import { SUPPORTED_UI_LOCALES } from '../../../../../src/shared/i18n/ui-locale'
import { NODE_PLATFORM_NAMES } from '../../../transport/connection/mobile-runtime-host-platform'
import {
  isPageStorageKey,
  PAGE_STORAGE_MAX_ENTRIES,
  PAGE_STORAGE_MAX_KEY_CHARS,
  PAGE_STORAGE_MAX_VALUE_CHARS
} from '../../page-storage/page-storage-keys'
import { BRIDGE_MAX_HOST_FIELD_CHARS } from './bridge-caps'

export const BridgeGrantsSchema = z.object({
  rpc: z.object({
    maxPendingRequests: z.number().int().positive(),
    maxSubscriptions: z.number().int().positive()
  }),
  native: z.array(z.string().min(1).max(64))
})

export type BridgeGrants = z.infer<typeof BridgeGrantsSchema>

// Forward only nonsecret host profile fields: web SecureStore is empty, but the bridge already owns credentials/RPC and the page needs host labels to render.
export const BridgeInitHostSchema = z.object({
  id: z.string().min(1).max(BRIDGE_MAX_HOST_FIELD_CHARS),
  name: z.string().min(1).max(BRIDGE_MAX_HOST_FIELD_CHARS),
  // Optional name metadata distinguishes phone overrides from desktop names; salvage unknown platform values so newer shells cannot invalidate the whole init.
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

// The app's resolved light/dark scheme, so the page paints the same palette as the native chrome around it.
export const BridgeColorSchemeSchema = z.enum(['light', 'dark'])
export type BridgeColorScheme = z.infer<typeof BridgeColorSchemeSchema>

// The app's resolved UI language, so page chrome matches the native chrome and the in-app override.
export const BridgeUiLocaleSchema = z.enum(SUPPORTED_UI_LOCALES)
export type BridgeUiLocale = z.infer<typeof BridgeUiLocaleSchema>

export const BridgeInitStorageSchema = z
  .record(
    z.string().min(1).max(PAGE_STORAGE_MAX_KEY_CHARS).refine(isPageStorageKey),
    z.string().max(PAGE_STORAGE_MAX_VALUE_CHARS)
  )
  .refine((entries) => Object.keys(entries).length <= PAGE_STORAGE_MAX_ENTRIES)
