// Each outfit's art, read the first time a picture wears it. Small art (for sidebar rows and other small
// pictures) comes with the outfit; the large art only a big picture reads. Both are baked bitmaps, too much
// to ship with the page for an outfit a user may never pick.
import { useSyncExternalStore } from 'react'
import type { BotMascotId } from '../../../../../shared/bot-avatar'
import type { BotAvatarOutfit } from '../../../../../shared/bots/avatars/bot-avatar-outfit'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

/** Pixel rect [x, y, width, height] of one sprite inside its outfit WebP sheet. */
export type BotOutfitRect = readonly [number, number, number, number]

/** Pixel dimensions [width, height] of an outfit WebP sprite sheet. */
export type BotOutfitSheetSize = readonly [number, number]

/** Resolved slice of an outfit WebP sprite sheet ready to draw. */
export type BotOutfitSprite = {
  sheet: string
  sheetSize: BotOutfitSheetSize
  rect: BotOutfitRect
}

/** One mascot's outfit. Its art is a bitmap baked from the vector art with its soft shading, so drawing
 *  it needs no SVG filter; an outfit that changes the face (the eyes looking down) also carries that face
 *  and the body lines it no longer draws. */
export type BotOutfitLayer = {
  /** Pixel rect in the small outfit WebP sprite sheet, baked for a 96 px tile. */
  rect: BotOutfitRect
  /** Where the art sits on the 128 px tile: x, y, width, height; the large art fills the same box. */
  at: readonly [number, number, number, number]
  face?: string
  /** With `face`: pixel rect of the redrawn mascot in the small outfit WebP sprite sheet. */
  faceRect?: BotOutfitRect
  /** Path data swapped in the mascot's body (not its defs): [from, to]. */
  redraw?: readonly (readonly [string, string])[]
}

export type BotOutfitLayers = {
  sheet: BotOutfitSheetSize
  layers: Partial<Record<BotMascotId, BotOutfitLayer>>
}

/** Each mascot's art baked for a 384 px tile, and any redrawn mascot at 512 px, in the large WebP sprite sheet. */
export type BotOutfitLargeArt = {
  sheet: BotOutfitSheetSize
  layers: Partial<Record<BotMascotId, { rect: BotOutfitRect; faceRect?: BotOutfitRect }>>
}

/** One lazily read file per outfit, with the pictures waiting for it. */
type OutfitFile<T> = {
  value: T | undefined
  reading: boolean
  listeners: Set<() => void>
  subscribe: (listener: () => void) => () => void
  /** One read, never retried on a timer: undefined when it failed. */
  readOnce: () => Promise<T | undefined>
}

const READ_RETRIES = 3
// Per file, a one-off read's failure, kept until the next real step so one failure isn't fetched per bot.
const onceFailures = new Set<() => void>()
const onlineRetries = new Set<() => void>()
let listeningOnline = false

function handleOutfitFilesOnline(): void {
  for (const retry of Array.from(onlineRetries)) {
    retry()
  }
}

function syncOutfitOnlineListener(): void {
  if (typeof window === 'undefined') {
    return
  }
  const want = onlineRetries.size > 0
  if (want && !listeningOnline) {
    window.addEventListener('online', handleOutfitFilesOnline)
    listeningOnline = true
  } else if (!want && listeningOnline) {
    window.removeEventListener('online', handleOutfitFilesOnline)
    listeningOnline = false
  }
}

/** A real step: one-off reads that failed may fetch again. */
export function allowOutfitReadsAgain(): void {
  for (const clear of onceFailures) {
    clear()
  }
}
const FIRST_RETRY_MS = 250

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`${url}: ${String(response.status)}`)
  }
  const value: T = await response.json()
  return value
}

// Fetched as plain files, not imported as modules: the browser keeps a failed module import for the page's
// life, so a read that failed once could never be tried again and the outfit stayed blank.
export function outfitFiles<T>(
  urls: Record<string, string>,
  pathOf: (outfit: BotAvatarOutfit) => string
): (outfit: BotAvatarOutfit) => OutfitFile<T> | null {
  const files = new Map<BotAvatarOutfit, OutfitFile<T>>()
  return (outfit) => {
    const url = urls[pathOf(outfit)]
    if (!url) {
      return null
    }
    const known = files.get(outfit)
    if (known) {
      return known
    }
    let failures = 0
    let onceFailed = false
    let reconnectQueued = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    onceFailures.add(() => {
      onceFailed = false
    })
    // One-off reads (a Slack icon) wait for one attempt only; a failure is theirs to try on a real step.
    const once = new Set<(value: T | undefined) => void>()
    const settleOnce = (): void => {
      for (const resolve of once) {
        resolve(file.value)
      }
      once.clear()
    }
    const clearRetryTimer = (): void => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
    }
    const retryOnOnline = (): void => {
      if (file.listeners.size === 0 || file.value !== undefined) {
        return
      }
      if (file.reading) {
        // Network returned while an attempt is in flight; grant a fresh retry cycle if it fails.
        reconnectQueued = true
        return
      }
      clearRetryTimer()
      failures = 0
      reconnectQueued = false
      load()
    }
    const attachOnlineRetry = (): void => {
      if (
        file.listeners.size > 0 &&
        file.value === undefined &&
        !onlineRetries.has(retryOnOnline)
      ) {
        onlineRetries.add(retryOnOnline)
        syncOutfitOnlineListener()
      }
    }
    const detachOnlineRetry = (): void => {
      reconnectQueued = false
      if (onlineRetries.delete(retryOnOnline)) {
        syncOutfitOnlineListener()
      }
    }
    const load = (): void => {
      clearRetryTimer()
      attachOnlineRetry()
      file.reading = true
      fetchJson<T>(url).then(
        (value) => {
          file.reading = false
          file.value = value
          failures = 0
          detachOnlineRetry()
          settleOnce()
          for (const waiting of file.listeners) {
            waiting()
          }
        },
        // A failed read is tried again soon while pictures still wait on it, a few times, on reconnect,
        // and by the next picture that wears the outfit.
        () => {
          file.reading = false
          failures += 1
          onceFailed = true
          settleOnce()
          if (file.listeners.size > 0) {
            attachOnlineRetry()
            if (reconnectQueued) {
              reconnectQueued = false
              failures = 0
              load()
              return
            }
            if (failures <= READ_RETRIES) {
              retryTimer = setTimeout(
                () => {
                  retryTimer = null
                  if (file.listeners.size > 0 && file.value === undefined && !file.reading) {
                    load()
                  }
                },
                FIRST_RETRY_MS * 2 ** (failures - 1)
              )
            }
          }
        }
      )
    }
    const file: OutfitFile<T> = {
      value: undefined,
      reading: false,
      listeners: new Set(),
      subscribe: (listener) => {
        const wasIdle = file.listeners.size === 0
        file.listeners.add(listener)
        if (file.value === undefined) {
          attachOnlineRetry()
          if (!file.reading && retryTimer === null) {
            failures = 0
            load()
          } else if (wasIdle && file.reading) {
            // Rejoined an in-flight read after an idle gap: grant a fresh retry cycle if it fails.
            reconnectQueued = true
          }
        }
        return () => {
          file.listeners.delete(listener)
          if (file.listeners.size === 0) {
            clearRetryTimer()
            detachOnlineRetry()
          }
        }
      },
      readOnce: () => {
        if (file.value !== undefined || onceFailed) {
          return Promise.resolve(file.value)
        }
        const read = new Promise<T | undefined>((resolve) => once.add(resolve))
        if (!file.reading) {
          load()
        }
        return read
      }
    }
    files.set(outfit, file)
    return file
  }
}

const SMALL_SHEET_URLS = import.meta.glob<string>(
  '../../../../../shared/bot-mascots/outfits/small/*.webp',
  { query: '?url', import: 'default', eager: true }
)
const LARGE_SHEET_URLS = import.meta.glob<string>(
  '../../../../../shared/bot-mascots/outfits/large/*.webp',
  { query: '?url', import: 'default', eager: true }
)

export function getBotOutfitSheetUrl(
  outfit: BotAvatarOutfit,
  size: 'small' | 'large'
): string | undefined {
  return size === 'large'
    ? LARGE_SHEET_URLS[`../../../../../shared/bot-mascots/outfits/large/${outfit}.webp`]
    : SMALL_SHEET_URLS[`../../../../../shared/bot-mascots/outfits/small/${outfit}.webp`]
}

// `no-inline`: these files are small enough that the bundler would otherwise embed each as a data URL in
// the code every page loads, for outfits a user may never pick.
const layerFile = outfitFiles<BotOutfitLayers>(
  import.meta.glob<string>('../../../../../shared/bot-mascots/outfits/*.json', {
    query: '?url&no-inline',
    import: 'default',
    eager: true
  }),
  (outfit) => `../../../../../shared/bot-mascots/outfits/${outfit}.json`
)
const largeArtFile = outfitFiles<BotOutfitLargeArt>(
  import.meta.glob<string>('../../../../../shared/bot-mascots/outfits/large/*.json', {
    query: '?url&no-inline',
    import: 'default',
    eager: true
  }),
  (outfit) => `../../../../../shared/bot-mascots/outfits/large/${outfit}.json`
)

const NO_SERVER_FILE = (): null => null

function useOutfitFile<T>(file: OutfitFile<T> | null): T | null | undefined {
  return useSyncExternalStore(
    file ? file.subscribe : subscribeToNothing,
    () => (file ? file.value : null),
    NO_SERVER_FILE
  )
}

/** `outfit`'s layers and large art, read now (for a picture drawn once); undefined when either read failed. */
export async function readBotOutfitArt(
  outfit: BotAvatarOutfit
): Promise<{ layers: BotOutfitLayers; large: BotOutfitLargeArt } | undefined> {
  const layers = layerFile(outfit)
  const large = largeArtFile(outfit)
  if (!layers || !large) {
    return undefined
  }
  const [layerValue, largeValue] = await Promise.all([layers.readOnce(), large.readOnce()])
  return layerValue && largeValue ? { layers: layerValue, large: largeValue } : undefined
}

/** `outfit`'s layers, read when first worn: undefined until they arrive, null for no outfit. */
export function useBotOutfitLayers(
  outfit: BotAvatarOutfit | null
): BotOutfitLayers | null | undefined {
  return useOutfitFile(outfit ? layerFile(outfit) : null)
}

/** `outfit`'s large art, read only for a big picture: undefined until it arrives, null when not wanted. */
export function useBotOutfitLargeArt(
  outfit: BotAvatarOutfit | null,
  large: boolean
): BotOutfitLargeArt | null | undefined {
  return useOutfitFile(outfit && large ? largeArtFile(outfit) : null)
}
