import { readBotAvatarUpload } from '@/lib/bot-catalog'
import { botHostGeneration } from '@/lib/bot-host-link-read'
import { botRefKey } from '@/lib/bot-hosts'
import type { AvatarUploadRef } from '@/lib/bot-avatar-rpc'
import { BoundedMap } from '../../../../../shared/collections/bounded-map'

type UploadEntry = { generation: number; src: string | null; verified: boolean }
type UploadRead = { src: string | null } | 'failed'
type PendingUpload = { generation: number; read: Promise<UploadRead> }

const uploads = new BoundedMap<string, UploadEntry>({
  maxEntries: 64,
  maxBytes: 8 * 1024 * 1024,
  sizeOf: (entry) => (entry.src ? entry.src.length * 2 : 0)
})
// Visible versions outlive LRU eviction and can coexist with a historical version in another view.
const mountedUploads = new Map<
  string,
  { src: string; verified: boolean; stale: boolean; count: number }
>()
const pendingUploads = new Map<string, PendingUpload>()
const latestUploads = new BoundedMap<string, string>({ maxEntries: 64 })
// Unverified keys from older hosts; empty for updated hosts. Capped: a read whose row left is never released.
const unverifiedUploads = new BoundedMap<string, true>({ maxEntries: 1024 })
const loadListeners = new Set<(key: string) => void>()

export function avatarUploadKey(ref: AvatarUploadRef): string {
  return ref.group ? `group:${botRefKey(ref)}` : botRefKey(ref)
}

function mountedBotUploadKey(key: string, version: string): string {
  return `${key}|${version}`
}

function isSwitchedUpload(key: string, uploadKey: string): boolean {
  const latest = latestUploads.peek(key)
  return latest !== undefined && latest !== uploadKey
}

export function subscribeToBotUploadLoads(listener: (key: string) => void): () => void {
  loadListeners.add(listener)
  return () => loadListeners.delete(listener)
}

// Verified PNGs are immutable; absences and unverified reads from older hosts expire on version change.
function selectUpload(key: string, version: string): string {
  const uploadKey = mountedBotUploadKey(key, version)
  const prev = latestUploads.get(key)
  if (prev !== uploadKey) {
    if (prev) {
      if (uploads.peek(prev)?.verified === false) {
        uploads.delete(prev)
      }
      const prevMounted = mountedUploads.get(prev)
      if (prevMounted && !prevMounted.verified) {
        prevMounted.stale = true
      } else if (!prevMounted) {
        unverifiedUploads.delete(prev)
      }
    }
    latestUploads.set(key, uploadKey)
    const entry = uploads.peek(uploadKey)
    if (entry && (entry.src === null || !entry.verified)) {
      uploads.delete(uploadKey)
    }
    const nextMounted = mountedUploads.get(uploadKey)
    if (nextMounted && !nextMounted.verified) {
      nextMounted.stale = true
    } else if (!nextMounted) {
      unverifiedUploads.delete(uploadKey)
    }
    pendingUploads.delete(uploadKey)
  }
  return uploadKey
}

/** Only committed consumers touch the LRU. */
export function retainBotUploadSrc(bot: AvatarUploadRef, version: string, src: string): () => void {
  const key = avatarUploadKey(bot)
  const uploadKey = mountedBotUploadKey(key, version)
  const cached = uploads.get(uploadKey)
  const existing = mountedUploads.get(uploadKey)
  const isCurrent = !isSwitchedUpload(key, uploadKey)
  const verified =
    cached?.src === src
      ? cached.verified
      : existing?.src === src
        ? existing.verified && !unverifiedUploads.has(uploadKey)
        : !unverifiedUploads.has(uploadKey)
  const stale = !verified && (!isCurrent || Boolean(existing?.src === src && existing.stale))
  const mounted = existing ?? { src, verified, stale, count: 0 }
  mounted.src = src
  mounted.verified = verified
  mounted.stale = stale
  mounted.count += 1
  mountedUploads.set(uploadKey, mounted)
  if ((!cached?.src || (!cached.verified && mounted.verified)) && !mounted.stale) {
    uploads.set(uploadKey, {
      generation: botHostGeneration(bot.hostId),
      src,
      verified: mounted.verified
    })
  }
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    mounted.count -= 1
    if (!mounted.count && mountedUploads.get(uploadKey) === mounted) {
      mountedUploads.delete(uploadKey)
      unverifiedUploads.delete(uploadKey)
    }
  }
}

/** Render-phase lookup. Absences expire on version change or reconnect; unverified reads expire on version change. */
export function peekBotUploadSrc(bot: AvatarUploadRef, version: string): string | null | undefined {
  const key = avatarUploadKey(bot)
  const uploadKey = mountedBotUploadKey(key, version)
  const mounted = mountedUploads.get(uploadKey)
  if (mounted && (mounted.verified || (!mounted.stale && !isSwitchedUpload(key, uploadKey)))) {
    return mounted.src
  }
  const cached = uploads.peek(uploadKey)
  if (!cached) {
    return undefined
  }
  if (cached.src) {
    return cached.verified || !isSwitchedUpload(key, uploadKey) ? cached.src : undefined
  }
  return latestUploads.peek(key) === uploadKey &&
    cached.generation === botHostGeneration(bot.hostId)
    ? cached.src
    : undefined
}

export function botUploadRead(
  bot: AvatarUploadRef,
  version: string,
  generation: number
): Promise<UploadRead> {
  const key = avatarUploadKey(bot)
  const uploadKey = selectUpload(key, version)
  const cached = uploads.get(uploadKey)
  const mounted = mountedUploads.get(uploadKey)
  if (mounted && (mounted.verified || !mounted.stale)) {
    if (!cached?.src) {
      uploads.set(uploadKey, { generation, src: mounted.src, verified: mounted.verified })
    }
    return Promise.resolve({ src: mounted.src })
  }
  if (cached && (cached.src || cached.generation === generation)) {
    return Promise.resolve({ src: cached.src })
  }
  const pending = pendingUploads.get(uploadKey)
  if (pending?.generation === generation) {
    return pending.read
  }
  const read: Promise<UploadRead> = readBotAvatarUpload(bot, version)
    .then(
      ({ png, verified }): UploadRead => {
        const src = png ? `data:image/png;base64,${png}` : null
        if (src && !verified && isSwitchedUpload(key, uploadKey)) {
          return 'failed'
        }
        const current = uploads.peek(uploadKey)
        if (current?.src && (current.verified || !verified || !src)) {
          return { src: current.src }
        }
        // A verified PNG is valid across reconnects. Only the newest read may record absence.
        if (src || pendingUploads.get(uploadKey)?.read === read) {
          if (src) {
            if (verified) {
              unverifiedUploads.delete(uploadKey)
            } else {
              unverifiedUploads.set(uploadKey, true)
            }
            const existingMounted = mountedUploads.get(uploadKey)
            if (existingMounted && (verified || !existingMounted.verified)) {
              existingMounted.src = src
              existingMounted.verified = verified
              existingMounted.stale = false
            }
          }
          uploads.set(uploadKey, { generation, src, verified })
          if (src) {
            loadListeners.forEach((listener) => listener(key))
          }
        }
        return { src }
      },
      (): UploadRead => 'failed'
    )
    .finally(() => {
      if (pendingUploads.get(uploadKey)?.read === read) {
        pendingUploads.delete(uploadKey)
      }
    })
  pendingUploads.set(uploadKey, { generation, read })
  return read
}

/** A data URL, null for a confirmed absence, or undefined if the host could not answer. */
export function readBotUploadSrc(
  bot: AvatarUploadRef,
  version: string
): Promise<string | null | undefined> {
  return botUploadRead(bot, version, botHostGeneration(bot.hostId)).then((read) =>
    read === 'failed' ? undefined : read.src
  )
}
