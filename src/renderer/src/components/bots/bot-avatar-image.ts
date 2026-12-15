// Where a bot's picture loads from: a bundled mascot, or its uploaded PNG read once per version.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { readBotAvatarPng } from '@/lib/bot-catalog'
import { readBotHostState, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botHostGeneration, useBotHostGeneration } from '@/lib/bot-host-link-read'
import { botRefKey, type BotOnHost, type BotRef } from '@/lib/bot-hosts'
import { parseBotAvatar } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import { wornBotOutfit } from '../../../../shared/bots/bot-avatar-outfit'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { useBotMascotLayers, type BotOutfitArt, type BotPictureSize } from './bot-mascot-look'

/** A read that failed (its host away or unreachable) says nothing about the picture, so it never
 *  replaces one already shown; one that answered null means the host has no picture for the bot. */
type UploadRead = { src: string | null } | 'failed'

type UploadEntry = {
  version: string
  generation: number
  seq: number
  read: Promise<UploadRead>
  // The finished answer, for a caller that may not ask the host now; undefined until it lands.
  src?: string | null
  loaded: boolean
  superseded: boolean
}

let nextUploadSeq = 0

const MAX_UPLOAD_ENTRIES = 64
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024

function uploadEntryBytes(entry: UploadEntry): number {
  return entry.src ? entry.src.length * 2 : 0
}

// Each bot's current upload only (by botRefKey), bounded by count and encoded bytes via LRU. A version
// names the upload's bytes, so a picture read once is kept; a failed read is dropped so the next try
// reads again, and an empty answer is read again once its host comes back (it may have changed while away).
const uploads = new BoundedMap<string, UploadEntry>({
  maxEntries: MAX_UPLOAD_ENTRIES,
  maxBytes: MAX_UPLOAD_BYTES,
  sizeOf: uploadEntryBytes
})
// Active data URLs held by mounted views (by `${botRefKey}|${version}`), ref-counted so mounted views
// share the same string synchronously without evicting each other when unmounted LRU is full.
const mountedUploads = new Map<string, { src: string; count: number }>()
// Outstanding reads stay outside the bounded cache so LRU eviction cannot let a stale older version win.
const inFlight = new Map<string, Set<UploadEntry>>()
// Latest requested version per active key; cleared when its last in-flight read settles.
const latestRequested = new Map<string, { version: string; seq: number }>()
// Told a bot's key (botRefKey) when a picture lands in the cache, so a view showing that bot's initial
// from its own failed or empty read takes the picture another view read.
const loadListeners = new Set<(key: string) => void>()

function mountedUploadKey(key: string, version: string): string {
  return `${key}|${version}`
}

function retainMountedUpload(uploadKey: string, src: string): () => void {
  const existing = mountedUploads.get(uploadKey)
  if (existing) {
    existing.count += 1
    existing.src = src
  } else {
    mountedUploads.set(uploadKey, { src, count: 1 })
  }
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const current = mountedUploads.get(uploadKey)
    if (!current) {
      return
    }
    current.count -= 1
    if (current.count <= 0) {
      mountedUploads.delete(uploadKey)
    }
  }
}

function findLoadedUploadSrc(key: string, version: string): string | null {
  const mounted = mountedUploads.get(mountedUploadKey(key, version))
  if (mounted) {
    return mounted.src
  }
  const cached = uploads.peek(key)
  return cached?.version === version && cached.loaded && cached.src ? cached.src : null
}

/** Hears each bot picture that lands in the shared cache, by botRefKey. */
export function subscribeToBotUploadLoads(listener: (key: string) => void): () => void {
  loadListeners.add(listener)
  return () => loadListeners.delete(listener)
}

function dropInFlight(key: string, entry: UploadEntry): void {
  const active = inFlight.get(key)
  if (active?.delete(entry) && active.size === 0) {
    inFlight.delete(key)
    latestRequested.delete(key)
  }
}

function uploadRead(bot: BotRef, version: string, generation: number): Promise<UploadRead> {
  const key = botRefKey(bot)
  const mounted = mountedUploads.get(mountedUploadKey(key, version))
  if (mounted) {
    return Promise.resolve({ src: mounted.src })
  }
  const cached = uploads.get(key)
  if (cached?.version === version && (cached.loaded || cached.generation === generation)) {
    return cached.read
  }
  const active = inFlight.get(key)
  const latest = latestRequested.get(key)
  if (active && latest?.version === version) {
    // Only join the newest matching in-flight request so an older same-version read before an intervening version cannot be reused.
    for (const pending of active) {
      if (
        !pending.superseded &&
        pending.version === version &&
        pending.generation === generation &&
        pending.seq === latest.seq
      ) {
        return pending.read
      }
    }
  }
  // A different version read immediately supersedes all earlier in-flight reads of other versions.
  if (active) {
    for (const pending of active) {
      if (pending.version !== version) {
        pending.superseded = true
      }
    }
  }
  // Drop an older version from the shared cache once a newer version read starts, matching single-slot semantics.
  if (cached && cached.version !== version) {
    uploads.delete(key)
  }
  const entry: UploadEntry = {
    version,
    generation,
    seq: ++nextUploadSeq,
    loaded: false,
    superseded: false,
    read: Promise.resolve<UploadRead>('failed')
  }
  latestRequested.set(key, { version, seq: entry.seq })
  entry.read = readBotAvatarPng(bot).then(
    (png): UploadRead => {
      const latestAtSettle = latestRequested.get(key)
      dropInFlight(key, entry)
      // An empty answer ('' from a zero-length file) shows no picture, so it is read again like null.
      entry.src = png ? `data:image/png;base64,${png}` : null
      entry.loaded = entry.src !== null
      if (entry.superseded) {
        return { src: entry.src }
      }
      // If a newer different-version read was requested more recently, never cache this older version.
      if (latestAtSettle && latestAtSettle.version !== version && latestAtSettle.seq > entry.seq) {
        return { src: entry.src }
      }
      const current = uploads.peek(key)
      if (current && current.version !== version && current.seq > entry.seq) {
        return { src: entry.src }
      }
      const remaining = inFlight.get(key)
      if (entry.loaded) {
        if (
          current &&
          current.version === version &&
          current.loaded &&
          entry.generation <= current.generation
        ) {
          return { src: entry.src }
        }
        // Mark older in-flight versions superseded once this version succeeds, even if later evicted from uploads.
        if (remaining) {
          for (const pending of remaining) {
            if (pending.version !== version && pending.seq < entry.seq) {
              pending.superseded = true
            }
          }
        }
        if (uploads.set(key, entry)) {
          loadListeners.forEach((listener) => listener(key))
        } else if (uploads.peek(key) === entry) {
          uploads.delete(key)
        }
      } else if (
        // Only the latest exact request may cache absence, so a stale null from an older read never suppresses retries.
        latestAtSettle?.version === version &&
        latestAtSettle.seq === entry.seq &&
        (!current ||
          current.version !== version ||
          (!current.loaded && entry.generation >= current.generation))
      ) {
        uploads.set(key, entry)
      }
      return { src: entry.src }
    },
    (): UploadRead => {
      dropInFlight(key, entry)
      return 'failed'
    }
  )
  const tracked = active ?? new Set<UploadEntry>()
  tracked.add(entry)
  if (!active) {
    inFlight.set(key, tracked)
  }
  return entry.read
}

/** The picture already loaded for this version, if any: shown without a read, even while its host is away. */
function loadedUploadRead(bot: BotRef, version: string): Promise<UploadRead> | null {
  const key = botRefKey(bot)
  const mounted = mountedUploads.get(mountedUploadKey(key, version))
  if (mounted) {
    return Promise.resolve({ src: mounted.src })
  }
  const cached = uploads.get(key)
  return cached?.version === version && cached.loaded ? cached.read : null
}

/** The shared cache's finished read of that version, if any: a data URL or null; undefined when none,
 *  or when it answered null before its host last came back (so it is read again). */
export function peekBotUploadSrc(bot: BotRef, version: string): string | null | undefined {
  const key = botRefKey(bot)
  const mounted = mountedUploads.get(mountedUploadKey(key, version))
  if (mounted) {
    return mounted.src
  }
  const cached = uploads.peek(key)
  if (cached?.version !== version) {
    return undefined
  }
  return cached.loaded || cached.generation === botHostGeneration(bot.hostId)
    ? cached.src
    : undefined
}

/** The bot's uploaded picture through the shared cache: a data URL, null for none, undefined when the
 *  read failed. */
export function readBotUploadSrc(bot: BotRef, version: string): Promise<string | null | undefined> {
  return uploadRead(bot, version, botHostGeneration(bot.hostId)).then((read) =>
    read === 'failed' ? undefined : read.src
  )
}

/** Only an away paired server is offline; this computer, or a host not listed, is tried. */
function useBotHostAway(hostId: ExecutionHostId): boolean {
  const read = (): boolean => readBotHostState(hostId) === 'offline'
  return useSyncExternalStore(subscribeToBotChanges, read, read)
}

type AvatarBot = Pick<Bot, 'id' | 'avatar' | 'avatarColor' | 'avatarOutfit'> & BotOnHost

/** The picture with its outfit's art as a second image over it, for a tile that can stack the two.
 *  `held` marks an earlier upload's picture still shown while the requested version loads: fine to
 *  show, never this version's bytes. */
export function useBotAvatarLook(
  bot: AvatarBot,
  size: BotPictureSize = 'small'
): { src: string | null; outfit: BotOutfitArt | null; held: boolean } {
  const parsed = parseBotAvatar(bot.avatar)
  const mascot = useBotMascotLayers(
    parsed?.kind === 'mascot' ? parsed.id : null,
    bot.avatarColor,
    wornBotOutfit(bot.avatarOutfit),
    size
  )
  const upload = useUploadSrc(bot)
  return mascot ? { ...mascot, held: false } : { ...upload, outfit: null }
}

type ShownUpload = {
  botKey: string
  version: string
  src: string | null
  /** Still shown while another version of this bot loads; asking for no upload, or that version's
   *  read failing, ends that. */
  holds: boolean
}

function useUploadSrc(bot: AvatarBot): { src: string | null; held: boolean } {
  const parsed = parseBotAvatar(bot.avatar)
  const { hostId, id } = bot
  const version = parsed?.kind === 'upload' ? parsed.version : null
  // The last picture this row read, with the bot and version it belongs to.
  const [upload, setUpload] = useState<ShownUpload | null>(null)
  const key = botRefKey({ hostId, id })
  const own = version && upload?.botKey === key ? upload : null
  const exact = own?.version === version
  // A mascot or another bot in between ends the hold, so the next upload starts from its initial;
  // asking for the shown version again lets it hold for the next one.
  const holds = exact || Boolean(own?.holds)
  const cached = version && !(exact && own?.src) ? findLoadedUploadSrc(key, version) : null
  if (version && cached) {
    setUpload({ botKey: key, version, src: cached, holds: true })
  } else if (upload && upload.holds !== holds) {
    setUpload({ ...upload, holds })
  }
  const away = useBotHostAway(hostId)
  // A paired server's picture read while it was away (as at launch, from its kept list) failed;
  // its coming back reads it again, so the row never stays on the initial.
  const generation = useBotHostGeneration(hostId)
  // A version names the bytes: once this mounted row holds it, reconnecting never re-downloads even if evicted from cache.
  const alreadyLoaded = Boolean(exact && own?.src)
  const shown = holds ? own : null
  useEffect(() => {
    if (!shown?.src) {
      return
    }
    return retainMountedUpload(mountedUploadKey(key, shown.version), shown.src)
  }, [key, shown])
  useEffect(() => {
    if (!version || alreadyLoaded) {
      return
    }
    const ref = { hostId, id }
    let live = true
    // A version names the bytes, so a picture shown for it stays: an empty or failed answer for the
    // same version never hides it, whatever the shared cache holds by then (another view may have put
    // an older version of this bot there). An empty answer replaces another version's held picture.
    const show = (src: string | null): void => {
      if (live) {
        setUpload((shown) =>
          src === null && (!shown || (shown.botKey === key && shown.version === version))
            ? shown
            : { botKey: key, version, src, holds: true }
        )
      }
    }
    // A failed read says nothing about this version: it only ends the hold, so asking for the held
    // version again still shows its picture at once.
    const release = (): void => {
      if (live) {
        setUpload((shown) =>
          shown && shown.version !== version ? { ...shown, holds: false } : shown
        )
      }
    }
    // A picture loaded for this version by any read (another view's, or one from before the host came
    // back that answered late) shows here too.
    const showLoaded = (): boolean => {
      const loaded = peekBotUploadSrc(ref, version)
      if (loaded) {
        show(loaded)
      }
      return Boolean(loaded)
    }
    const stopLoads = subscribeToBotUploadLoads((loadedKey) => {
      if (loadedKey === key) {
        showLoaded()
      }
    })
    // An away server can't answer, but a picture already loaded from it still shows.
    const pending = away ? loadedUploadRead(ref, version) : uploadRead(ref, version, generation)
    if (!pending) {
      release()
    }
    void pending?.then((read) => {
      if (read === 'failed') {
        release()
      } else if (read.src || !showLoaded()) {
        show(read.src)
      }
    })
    return () => {
      live = false
      stopLoads()
    }
  }, [hostId, id, key, version, away, generation, alreadyLoaded])
  const src = own && holds ? own.src : null
  return { src, held: src !== null && !exact }
}
