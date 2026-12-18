import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import { z } from 'zod'
import type { DeviceScope } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isDevicePublicKeyB64 } from '../../../../../shared/remote-runtime/pairing/device-key-proof'
import { validRelayBinding } from './device-registry-row-validation'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'

export type BotShareGrant = { botId: string; accountId: string }

/** Whether the share a row stands on is still on the bot's list; a row without one signs in as nothing. */
export type BotShareGranted = (grant: Pick<BotShareGrant, 'botId' | 'accountId'>) => boolean

export type BotShareDevice = BotShareGrant & {
  deviceId: string
  /** `runtime`: the teammate's desktop; `mobile`: a phone that desktop provisioned (`parentDeviceId`). */
  scope: DeviceScope
  devicePublicKeyB64: string
  pairedAt: number
  relayBinding?: RelayDeviceBinding
  /** Retain cleanup across interruption between publishing the replacement and queueing the revoke. */
  retiredBinding?: RelayDeviceBinding
  parentDeviceId?: string
  /** A phone's: the share its credential was installed with Orca Cloud under, to remove it there. */
  shareId?: string
}

export type BotShareDeviceLookup =
  | { kind: 'found'; device: BotShareDevice }
  | { kind: 'unknown' }
  // Its parent is gone: revoked with it, but not yet removed.
  | { kind: 'refused' }
  // The file can't be read (or wasn't whole), which proves nothing absent.
  | { kind: 'unavailable' }

const NonEmpty = lazyZodSchema(() => z.string().min(1))
const BotShareDeviceRow = lazyZodSchema(() =>
  z.looseObject({
    deviceId: NonEmpty,
    botId: NonEmpty,
    accountId: NonEmpty,
    // Legacy rows from older builds may carry `name`; accept and drop on save.
    name: z.unknown().optional(),
    scope: z.enum(['runtime', 'mobile']),
    devicePublicKeyB64: z.string().refine(isDevicePublicKeyB64),
    pairedAt: z.number().finite(),
    relayBinding: z.unknown().optional(),
    retiredBinding: z
      .object({
        relayHostId: NonEmpty,
        relayDeviceId: NonEmpty,
        ownerIdentityKey: NonEmpty,
        inviteExpiresAt: z.number().finite().optional()
      })
      .optional(),
    parentDeviceId: NonEmpty.optional(),
    shareId: NonEmpty.optional()
  })
)
export const BotShareDevicesFile = lazyZodSchema(() =>
  z.object({ v: z.literal(1), devices: z.array(z.unknown()) })
)

/** A row is used only whole; one that fails its schema is refused, never read as anything else. */
export function parseRow(value: unknown): BotShareDevice | null {
  const row = BotShareDeviceRow.safeParse(value)
  if (!row.success) {
    return null
  }
  const { relayBinding, name: _legacyName, ...rest } = row.data
  const binding = validRelayBinding(relayBinding, rest.deviceId)
  return binding ? { ...rest, relayBinding: binding } : rest
}
