import { readBotAvatarPng } from '@/lib/bot-catalog'
import { botHostGeneration } from '@/lib/bot-host-link-read'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { BoundedMap } from '../../../../shared/collections/bounded-map'

type UploadEntry = { generation: number; src: string | null }
type UploadRead = { src: string | null } | 'failed'
type PendingUpload = { generation: number; read: Promise<UploadRead> }

const uploads = new BoundedMap<string, UploadEntry>({
  maxEntries: 64,
  maxBytes: 8 * 1024 * 1024,
  sizeOf: (entry) => (entry.src ? entry.src.length * 2 : 0)
})
// Visible versions outlive LRU eviction and can coexist with a historical version in another view.
const mountedUploads = new Map<string, { src: string; count: number }>()
const pendingUploads = new Map<string, PendingUpload>()
const latestUploads = new BoundedMap<string, string>({ maxEntries: 64 })
const loadListeners = new Set<(key: string) => void>()

function mountedBotUploadKey(key: string, version: string): string {
  return `${key}|${version}`
}

export function subscribeToBotUploadLoads(listener: (key: string) => void): () => void {
  loadListeners.add(listener)
  return () => loadListeners.delete(listener)
}

// A PNG names immutable bytes, but a miss only describes the last requested version.
function selectUpload(key: string, version: string): string {
  const uploadKey = mountedBotUploadKey(key, version)
  if (latestUploads.get(key) !== uploadKey) {
    latestUploads.set(key, uploadKey)
    if (uploads.peek(uploadKey)?.src === null) {
      uploads.delete(uploadKey)
    }
    pendingUploads.delete(uploadKey)
  }
  return uploadKey
}

/** Only committed consumers touch the LRU. */
export function retainBotUploadSrc(bot: BotRef, version: string, src: string): () => void {
  const uploadKey = selectUpload(botRefKey(bot), version)
  const mounted = mountedUploads.get(uploadKey) ?? { src, count: 0 }
  mounted.count += 1
  mountedUploads.set(uploadKey, mounted)
  if (!uploads.get(uploadKey)?.src) {
    uploads.set(uploadKey, { generation: botHostGeneration(bot.hostId), src })
  }
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    mounted.count -= 1
    if (!mounted.count) {
      mountedUploads.delete(uploadKey)
    }
  }
}

/** Render-phase lookup. An absence expires on a version change or reconnect. */
export function peekBotUploadSrc(bot: BotRef, version: string): string | null | undefined {
  const key = botRefKey(bot)
  const uploadKey = mountedBotUploadKey(key, version)
  const mounted = mountedUploads.get(uploadKey)
  if (mounted) {
    return mounted.src
  }
  const cached = uploads.peek(uploadKey)
  if (!cached) {
    return undefined
  }
  return cached.src ||
    (latestUploads.peek(key) === uploadKey && cached.generation === botHostGeneration(bot.hostId))
    ? cached.src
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
  if (mounted) {
    if (!cached?.src) {
      uploads.set(uploadKey, { generation, src: mounted.src })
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
  const read: Promise<UploadRead> = readBotAvatarPng(bot, version)
    .then(
      (png): UploadRead => {
        const src = png ? `data:image/png;base64,${png}` : null
        const current = uploads.peek(uploadKey)
        if (current?.src) {
          return { src: current.src }
        }
        // A matching PNG is valid across reconnects. Only the newest read may record absence.
        if (src || pendingUploads.get(uploadKey)?.read === read) {
          uploads.set(uploadKey, { generation, src })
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
export function readBotUploadSrc(bot: BotRef, version: string): Promise<string | null | undefined> {
  return botUploadRead(bot, version, botHostGeneration(bot.hostId)).then((read) =>
    read === 'failed' ? undefined : read.src
  )
}
