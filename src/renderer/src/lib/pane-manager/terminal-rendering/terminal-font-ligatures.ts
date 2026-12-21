// The browser bundle patch exposes the addon's own CSS parser and GSUB loader.
// Keep discovery here so no terminal owns an uncancellable copy of the parser.
import { loadBuffer, parseFontFamilies } from '@xterm/addon-ligatures'

type Font = NonNullable<ReturnType<typeof loadBuffer>>
type Face = { family: string; blob?: () => Promise<Blob> }
type Subscriber = { family: string; ready: (font: Font) => void }
type Entry = {
  face: Face
  subscribers: Set<Subscriber>
  inFlight: boolean
  unsupported?: boolean
  font?: Font
}
const genericFamilies = new Set([
  'serif',
  'sans-serif',
  'cursive',
  'fantasy',
  'monospace',
  'system-ui',
  'emoji',
  'math',
  'fangsong'
])

// Window-local. Drop parsed data with the last pane using the face.
const waiting = new Set<Subscriber>()
// Discovery can return fresh objects for the same family. Keep existing subscribers
// together when retrying a failed read with a newly discovered face.
const entries = new Map<string, Entry>()
let inventory: Face[] | undefined
let discovery: symbol | undefined

async function parseFace(familyKey: string, entry: Entry): Promise<void> {
  const face = entry.face
  try {
    const blob = await face.blob?.()
    if (!blob) {
      // Keep subscribers so a later pane can retry the same face.
      return
    }
    if (entries.get(familyKey) !== entry || !entry.subscribers.size) {
      return
    }
    const buffer = await blob.arrayBuffer()
    if (entries.get(familyKey) !== entry || !entry.subscribers.size) {
      return
    }
    const parsed = loadBuffer(buffer)
    if (!parsed) {
      entry.unsupported = true
      return
    }
    entry.font = parsed
  } catch {
    // Keep failed subscribers; a later attach retries the shared read.
    return
  } finally {
    entry.inFlight = false
    if (!entry.subscribers.size && entries.get(familyKey) === entry) {
      entries.delete(familyKey)
    } else if (!entry.font && !entry.unsupported && entry.face !== face && entry.subscribers.size) {
      // A fresh face arrived during the failed read. Retry it once for all waiting panes.
      entry.inFlight = true
      void parseFace(familyKey, entry)
    }
  }
  if (!entry.font) {
    return
  }
  for (const subscriber of entry.subscribers) {
    subscriber.ready(entry.font)
  }
}

function attach(subscriber: Subscriber, faces: Face[] | undefined): 'discover' | undefined {
  if (!faces && !entries.size) {
    return 'discover'
  }
  let families: string[]
  try {
    families = parseFontFamilies(`${subscriber.family},`)
  } catch {
    // An incomplete CSS quote in a settings preview must not break other panes.
    return
  }
  for (const family of families) {
    const familyKey = family.trim().toLowerCase()
    if (!familyKey) {
      continue
    }
    if (genericFamilies.has(familyKey)) {
      return
    }
    const existing = entries.get(familyKey)
    const face = faces
      ? faces.find((item) => item.family.toLowerCase() === familyKey)
      : existing?.face
    if (!face) {
      // Reuse a pending primary read, but rediscover before choosing any fallback.
      if (!faces) {
        return 'discover'
      }
      continue
    }
    if (!face.blob) {
      return
    }
    if (existing) {
      existing.subscribers.add(subscriber)
      if (existing.font) {
        const font = existing.font
        // Never re-enter xterm refresh while a row is being joined.
        queueMicrotask(() => {
          if (existing.subscribers.has(subscriber)) {
            subscriber.ready(font)
          }
        })
      } else if (existing.unsupported) {
        return
      } else {
        existing.face = face
        if (!existing.inFlight) {
          existing.inFlight = true
          void parseFace(familyKey, existing)
        }
      }
    } else {
      const entry: Entry = { face, subscribers: new Set([subscriber]), inFlight: true }
      entries.set(familyKey, entry)
      void parseFace(familyKey, entry)
    }
    return
  }
  return undefined
}

async function discover(request: symbol): Promise<void> {
  try {
    const faces = await window.queryLocalFonts?.()
    if (discovery !== request || !faces?.length) {
      return
    }
    inventory = faces
    for (const subscriber of waiting) {
      waiting.delete(subscriber)
      attach(subscriber, faces)
    }
  } catch {
    // Access requires activation. The next pane retries for all waiting panes.
  } finally {
    if (discovery === request) {
      discovery = undefined
    }
  }
}

export function subscribeFontLigatures(family: string, ready: Subscriber['ready']): () => void {
  const subscriber = { family, ready }
  if (attach(subscriber, inventory) === 'discover') {
    waiting.add(subscriber)
    if (!discovery) {
      discovery = Symbol()
      void discover(discovery)
    }
  }
  return () => {
    if (waiting.delete(subscriber) && !waiting.size) {
      discovery = undefined
    }
    let hasSubscribers = false
    for (const [familyKey, entry] of entries) {
      if (entry.subscribers.delete(subscriber) && !entry.subscribers.size && !entry.inFlight) {
        entries.delete(familyKey)
      }
      hasSubscribers ||= entry.subscribers.size > 0
    }
    if (!hasSubscribers) {
      inventory = undefined
    }
  }
}
