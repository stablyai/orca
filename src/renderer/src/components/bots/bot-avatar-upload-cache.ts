import { readBotAvatarPng } from '@/lib/bot-catalog'
import { botHostGeneration } from '@/lib/bot-host-link-read'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { BoundedMap } from '../../../../shared/collections/bounded-map'

type UploadEntry = { version: string; generation: number; src: string | null }
type UploadRead = { src: string | null } | 'failed'
type PendingVersion = {
  version: string
  count: number
  latest?: { generation: number; read: Promise<UploadRead> }
}

const uploads = new BoundedMap<string, UploadEntry>({
  maxEntries: 64,
  maxBytes: 8 * 1024 * 1024,
  sizeOf: (entry) => (entry.src ? entry.src.length * 2 : 0)
})
// Visible versions outlive LRU eviction and can coexist with a historical version in another view.
const mountedUploads = new Map<string, { src: string; count: number }>()
// A version change retires the whole set of reads, even across reconnects and a switch back.
const pendingVersions = new Map<string, PendingVersion>()
const loadListeners = new Set<(key: string) => void>()

export function mountedBotUploadKey(key: string, version: string): string {
  return `${key}|${version}`
}

export function subscribeToBotUploadLoads(listener: (key: string) => void): () => void {
  loadListeners.add(listener)
  return () => loadListeners.delete(listener)
}

function selectVersion(key: string, version: string): UploadEntry | undefined {
  const pending = pendingVersions.get(key)
  if (pending && pending.version !== version) {
    pendingVersions.delete(key)
  }
  const cached = uploads.get(key)
  if (cached?.version === version) {
    return cached
  }
  uploads.delete(key)
  return undefined
}

/** Only committed consumers change which version wins and touch the LRU. */
export function retainBotUploadSrc(bot: BotRef, version: string, src: string): () => void {
  const key = botRefKey(bot)
  const uploadKey = mountedBotUploadKey(key, version)
  const mounted = mountedUploads.get(uploadKey) ?? { src, count: 0 }
  mounted.count += 1
  mountedUploads.set(uploadKey, mounted)
  if (!selectVersion(key, version)?.src) {
    uploads.set(key, { version, generation: botHostGeneration(bot.hostId), src })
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

/** Render-phase lookup. A cached absence expires when the paired host comes back. */
export function peekBotUploadSrc(bot: BotRef, version: string): string | null | undefined {
  const key = botRefKey(bot)
  const mounted = mountedUploads.get(mountedBotUploadKey(key, version))
  if (mounted) {
    return mounted.src
  }
  const cached = uploads.peek(key)
  if (cached?.version !== version) {
    return undefined
  }
  return cached.src || cached.generation === botHostGeneration(bot.hostId) ? cached.src : undefined
}

export function botUploadRead(
  bot: BotRef,
  version: string,
  generation: number
): Promise<UploadRead> {
  const key = botRefKey(bot)
  const cached = selectVersion(key, version)
  const mounted = mountedUploads.get(mountedBotUploadKey(key, version))
  if (mounted) {
    if (!cached?.src) {
      uploads.set(key, { version, generation, src: mounted.src })
    }
    return Promise.resolve({ src: mounted.src })
  }
  if (cached && (cached.src || cached.generation === generation)) {
    return Promise.resolve({ src: cached.src })
  }
  const pending: PendingVersion = pendingVersions.get(key) ?? { version, count: 0 }
  if (pending.latest?.generation === generation) {
    return pending.latest.read
  }
  pendingVersions.set(key, pending)
  pending.count += 1
  const read: Promise<UploadRead> = readBotAvatarPng(bot)
    .then(
      (png): UploadRead => {
        if (pendingVersions.get(key) !== pending) {
          return 'failed'
        }
        const src = png ? `data:image/png;base64,${png}` : null
        const current = uploads.peek(key)
        if (current?.src) {
          return { src: current.src }
        }
        // A matching PNG is valid across reconnects. Only the newest read may record absence.
        if (src || pending.latest?.read === read) {
          uploads.set(key, { version, generation, src })
          if (src) {
            loadListeners.forEach((listener) => listener(key))
          }
        }
        return { src }
      },
      (): UploadRead => 'failed'
    )
    .finally(() => {
      if (pending.latest?.read === read) {
        pending.latest = undefined
      }
      pending.count -= 1
      if (!pending.count && pendingVersions.get(key) === pending) {
        pendingVersions.delete(key)
      }
    })
  pending.latest = { generation, read }
  return read
}

/** A data URL, null for a confirmed absence, or undefined if the host could not answer. */
export function readBotUploadSrc(bot: BotRef, version: string): Promise<string | null | undefined> {
  return botUploadRead(bot, version, botHostGeneration(bot.hostId)).then((read) =>
    read === 'failed' ? undefined : read.src
  )
}
