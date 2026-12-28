import { readBotAvatarUpload } from '@/lib/bot-catalog'
import { botHostGeneration } from '@/lib/bot-host-link-read'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import {
  BOT_AVATAR_POSES,
  BOT_AVATAR_VARIANTS_PREFIX,
  type BotAvatarVariants
} from '#shared/bot-avatar'
import { BoundedMap } from '../../../../../shared/collections/bounded-map'

/** `variants` is undefined until a read has asked for them, then null when the host has none. */
export type LoadedUpload = { src: string | null; variants?: BotAvatarVariants | null }
type UploadEntry = LoadedUpload & { generation: number; verified: boolean }
type UploadRead = LoadedUpload | 'failed'
type PendingUpload = { generation: number; read: Promise<UploadRead> }

const uploads = new BoundedMap<string, UploadEntry>({
  maxEntries: 64,
  maxBytes: 8 * 1024 * 1024,
  sizeOf: ({ src, variants }) =>
    BOT_AVATAR_POSES.reduce(
      (sum, pose) => sum + (variants?.[pose]?.length ?? 0),
      src?.length ?? 0
    ) * 2
})
// Visible versions outlive LRU eviction and can coexist with a historical version in another view.
const mountedUploads = new Map<
  string,
  {
    src: string
    variants?: LoadedUpload['variants']
    verified: boolean
    stale: boolean
    count: number
  }
>()
const pendingUploads = new Map<string, PendingUpload>()
const latestUploads = new BoundedMap<string, string>({ maxEntries: 64 })
// Unverified keys from older hosts; empty for updated hosts. Capped: a read whose row left is never released.
const unverifiedUploads = new BoundedMap<string, true>({ maxEntries: 1024 })
const loadListeners = new Set<(key: string) => void>()

function mountedBotUploadKey(key: string, version: string): string {
  return `${key}|${version}`
}

/** Whether a loaded picture still lacks the animations its version names, as one a group shared does. */
export function lacksVariants(version: string, { variants }: LoadedUpload): boolean {
  return variants === undefined && version.startsWith(BOT_AVATAR_VARIANTS_PREFIX)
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
export function retainBotUploadSrc(
  bot: BotRef,
  version: string,
  src: string,
  loaded?: LoadedUpload['variants']
): () => void {
  const key = botRefKey(bot)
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
  const variants =
    loaded ??
    (cached?.src === src ? cached.variants : undefined) ??
    (existing?.src === src ? existing.variants : undefined) ??
    loaded
  const mounted = existing ?? { src, verified, stale, count: 0 }
  mounted.src = src
  mounted.variants = variants
  mounted.verified = verified
  mounted.stale = stale
  mounted.count += 1
  mountedUploads.set(uploadKey, mounted)
  if ((!cached?.src || (!cached.verified && mounted.verified)) && !mounted.stale) {
    uploads.set(uploadKey, {
      generation: botHostGeneration(bot.hostId),
      src,
      variants,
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
export function peekBotUploadSrc(bot: BotRef, version: string): string | null | undefined {
  return peekBotUpload(bot, version)?.src
}

export function peekBotUpload(bot: BotRef, version: string): LoadedUpload | undefined {
  const key = botRefKey(bot)
  const uploadKey = mountedBotUploadKey(key, version)
  const mounted = mountedUploads.get(uploadKey)
  if (mounted && (mounted.verified || (!mounted.stale && !isSwitchedUpload(key, uploadKey)))) {
    return mounted
  }
  const cached = uploads.peek(uploadKey)
  if (!cached) {
    return undefined
  }
  if (cached.src) {
    return cached.verified || !isSwitchedUpload(key, uploadKey) ? cached : undefined
  }
  return latestUploads.peek(key) === uploadKey &&
    cached.generation === botHostGeneration(bot.hostId)
    ? cached
    : undefined
}

export function botUploadRead(
  bot: BotRef,
  version: string,
  generation: number
): Promise<UploadRead> {
  const key = botRefKey(bot)
  const uploadKey = selectUpload(key, version)
  const cached = uploads.get(uploadKey)
  const mounted = mountedUploads.get(uploadKey)
  if (mounted && (mounted.verified || !mounted.stale) && !lacksVariants(version, mounted)) {
    if (!cached?.src) {
      uploads.set(uploadKey, {
        generation,
        src: mounted.src,
        variants: mounted.variants,
        verified: mounted.verified
      })
    }
    return Promise.resolve(mounted)
  }
  if (cached && (cached.src ? !lacksVariants(version, cached) : cached.generation === generation)) {
    return Promise.resolve(cached)
  }
  const pending = pendingUploads.get(uploadKey)
  if (pending?.generation === generation) {
    return pending.read
  }
  const read: Promise<UploadRead> = readBotAvatarUpload(bot, version)
    .then(
      ({ png, variants: loaded, verified }): UploadRead => {
        const variants = loaded ?? null
        const src = png ? `data:image/png;base64,${png}` : null
        if (src && !verified && isSwitchedUpload(key, uploadKey)) {
          return 'failed'
        }
        const current = uploads.peek(uploadKey)
        if (
          current?.src &&
          (current.verified || !verified || !src) &&
          !(src && lacksVariants(version, current))
        ) {
          return current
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
              existingMounted.variants = variants
              existingMounted.verified = verified
              existingMounted.stale = false
            }
          }
          uploads.set(uploadKey, { generation, src, variants, verified })
          if (src) {
            loadListeners.forEach((listener) => listener(key))
          }
        }
        return { src, variants }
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
export function readBotUploadSrc(bot: BotRef, version: string): Promise<string | null | undefined> {
  return botUploadRead(bot, version, botHostGeneration(bot.hostId)).then((read) =>
    read === 'failed' ? undefined : read.src
  )
}
