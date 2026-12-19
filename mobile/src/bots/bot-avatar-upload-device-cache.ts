import {
  decodeDeviceStoreValue,
  DEVICE_STORE_MAX_VALUE_LENGTH,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { keptServerBotStore as deviceStore } from './kept-server-bot-store'

const AVATAR_STORE_KEY_PREFIX = 'bots.avatar.v1|'

type FenceReason = 'forget' | 'revoke' | 'accept'
type FenceListener = (pairedHostId: string, reason: FenceReason) => void

// Per-paired-host fence: unpairing or revocation bumps generation so in-flight reads and writes drop cleanly.
const hostGenerations = new Map<string, number>()
// Bumped only when a revoked host is accepted again so mounted avatars restart without re-reading on unpair.
const hostAcceptRevisions = new Map<string, number>()
const revokedHosts = new Set<string>()
const fenceListeners = new Set<FenceListener>()
// Tracks known or pending disk slots so a null/oversized reply invalidates an older pending write.
const storedOnDisk = new Set<string>()
const diskWriteSeq = new Map<string, number>()

const idOwnedBy = (id: string, pairedHostId: string): boolean =>
  id.startsWith(`${pairedHostId}\0`) || id.startsWith(`${pairedHostId}\n`)

function dropDiskTracking(pairedHostId: string): void {
  for (const collection of [storedOnDisk, diskWriteSeq] as const) {
    for (const id of collection.keys()) {
      if (idOwnedBy(id, pairedHostId)) {
        collection.delete(id)
      }
    }
  }
}

export const onBotAvatarHostFence = (listener: FenceListener): void => {
  fenceListeners.add(listener)
}
export const botAvatarHostGeneration = (pairedHostId: string): number =>
  hostGenerations.get(pairedHostId) ?? 0
export const botAvatarHostAcceptRevision = (pairedHostId: string): number =>
  hostAcceptRevisions.get(pairedHostId) ?? 0
export const isBotAvatarHostRevoked = (pairedHostId: string): boolean =>
  revokedHosts.has(pairedHostId)
export const isBotAvatarHostUsable = (pairedHostId: string, generation: number): boolean =>
  !revokedHosts.has(pairedHostId) && botAvatarHostGeneration(pairedHostId) === generation

export function forgetBotAvatarHostFence(pairedHostId: string): void {
  hostGenerations.set(pairedHostId, botAvatarHostGeneration(pairedHostId) + 1)
  revokedHosts.delete(pairedHostId)
  dropDiskTracking(pairedHostId)
  fenceListeners.forEach((listener) => listener(pairedHostId, 'forget'))
}

/** A definite revocation (K6) drops cached pictures and fences disk reads/writes until accepted again. */
export function setBotAvatarRevoked(pairedHostId: string, revoked: boolean): void {
  if (revoked === revokedHosts.has(pairedHostId)) {
    return
  }
  hostGenerations.set(pairedHostId, botAvatarHostGeneration(pairedHostId) + 1)
  if (revoked) {
    revokedHosts.add(pairedHostId)
  } else {
    revokedHosts.delete(pairedHostId)
    hostAcceptRevisions.set(pairedHostId, botAvatarHostAcceptRevision(pairedHostId) + 1)
  }
  dropDiskTracking(pairedHostId)
  fenceListeners.forEach((listener) => listener(pairedHostId, revoked ? 'revoke' : 'accept'))
}

const avatarStoreKey = (hostKey: string, botId: string): string =>
  `${AVATAR_STORE_KEY_PREFIX}${hostKey}\0${botId}`

function parseStoredBotAvatar(raw: string): { avatar: string; png: string } | null {
  const value = decodeDeviceStoreValue(raw)
  if (
    typeof value === 'object' &&
    value !== null &&
    'v' in value &&
    'avatar' in value &&
    'png' in value &&
    value.v === 1 &&
    typeof value.avatar === 'string' &&
    value.avatar.length > 0 &&
    typeof value.png === 'string' &&
    value.png.length > 0
  ) {
    return { avatar: value.avatar, png: value.png }
  }
  return null
}

function encodeStoredBotAvatar(avatar: string, png: string): string | null {
  // Base64 of a deflated PNG stays ~png.length after gzip+base64; skip synchronous gzip past the store cap.
  if (png.length === 0 || png.length > DEVICE_STORE_MAX_VALUE_LENGTH) {
    return null
  }
  try {
    const encoded = encodeDeviceStoreValue({ v: 1, avatar, png })
    return encoded.length <= DEVICE_STORE_MAX_VALUE_LENGTH ? encoded : null
  } catch {
    return null
  }
}

export type StoredBotAvatarRead =
  | { readonly kind: 'hit'; readonly avatar: string; readonly png: string }
  | { readonly kind: 'corrupt' }
  | { readonly kind: 'miss' }

export async function readStoredBotAvatar(
  id: string,
  pairedHostId: string,
  hostKey: string,
  botId: string,
  generation: number
): Promise<StoredBotAvatarRead> {
  try {
    const store = await deviceStore()
    if (!store || !isBotAvatarHostUsable(pairedHostId, generation)) {
      return { kind: 'miss' }
    }
    const read = await store.read(pairedHostId, 'cache', [avatarStoreKey(hostKey, botId)])
    const raw =
      read.status === 'ok' && isBotAvatarHostUsable(pairedHostId, generation)
        ? (read.values[0] ?? null)
        : null
    if (raw === null) {
      return { kind: 'miss' }
    }
    storedOnDisk.add(id)
    const parsed = parseStoredBotAvatar(raw)
    return parsed ? { kind: 'hit', ...parsed } : { kind: 'corrupt' }
  } catch {
    return { kind: 'miss' }
  }
}

/** Persists a host-labeled upload or deletes a stale/pending disk slot when replaced by null or an oversized PNG. */
export function persistBotAvatarToDeviceStore(
  id: string,
  pairedHostId: string,
  hostKey: string,
  botId: string,
  png: string | null,
  servedAvatar: string | null | undefined,
  generation: number
): void {
  // Older hosts omit `avatar`; skip versioned disk writes rather than mislabeling bytes.
  const payload =
    png && servedAvatar && png.length <= DEVICE_STORE_MAX_VALUE_LENGTH
      ? { avatar: servedAvatar, png }
      : null
  const hadSlot = storedOnDisk.has(id)
  const shouldDeleteStale = hadSlot && (png === null || servedAvatar !== undefined)
  if (payload === null && !shouldDeleteStale) {
    return
  }
  const seq = (diskWriteSeq.get(id) ?? 0) + 1
  diskWriteSeq.set(id, seq)
  if (payload !== null) {
    // Mark synchronously so a newer null/oversized reply queues a delete behind this pending write.
    storedOnDisk.add(id)
  }
  void deviceStore()
    .then(async (store) => {
      if (!store || !isBotAvatarHostUsable(pairedHostId, generation)) {
        return 'skipped' as const
      }
      // Encode only after confirming a native store exists, avoiding gzip work on web.
      const value = payload ? encodeStoredBotAvatar(payload.avatar, payload.png) : null
      if (value === null && payload !== null && !hadSlot) {
        return 'skipped' as const
      }
      const result = await store.write(pairedHostId, 'cache', [
        { key: avatarStoreKey(hostKey, botId), value }
      ])
      if (!result.written) {
        return 'skipped' as const
      }
      return value === null ? ('deleted' as const) : ('written' as const)
    })
    .catch(() => 'skipped' as const)
    .then((outcome) => {
      if (diskWriteSeq.get(id) !== seq || !isBotAvatarHostUsable(pairedHostId, generation)) {
        return
      }
      if (outcome === 'deleted' || (outcome === 'skipped' && !hadSlot)) {
        storedOnDisk.delete(id)
      }
    })
}
