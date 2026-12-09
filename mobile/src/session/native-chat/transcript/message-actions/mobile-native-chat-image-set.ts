import type { MobileNativeChatViewedImage } from './mobile-native-chat-row-overlays'

type Entry = { image: MobileNativeChatViewedImage; node: () => unknown }
type Ordered = { compareDocumentPosition: (other: unknown) => number }

const DOCUMENT_POSITION_PRECEDING = 2
const DOCUMENT_POSITION_FOLLOWING = 4

// RN types thumbnails as native handles; in the web shell they are DOM nodes.
function isOrdered(node: unknown): node is Ordered {
  return typeof node === 'object' && node !== null && 'compareDocumentPosition' in node
}

// The transcript draws top to bottom, so document order is reading order; without nodes, mount order stands.
function byReadingOrder(a: Entry, b: Entry): number {
  const from = a.node()
  const to = b.node()
  if (!isOrdered(from) || !isOrdered(to)) {
    return 0
  }
  const position = from.compareDocumentPosition(to)
  return position & DOCUMENT_POSITION_FOLLOWING
    ? -1
    : position & DOCUMENT_POSITION_PRECEDING
      ? 1
      : 0
}

function sameSlot(a: MobileNativeChatViewedImage, b: MobileNativeChatViewedImage): boolean {
  return a.slot !== undefined && a.slot === b.slot
}

// A redrawn row registers the same picture under a new slot.
function samePicture(a: MobileNativeChatViewedImage, b: MobileNativeChatViewedImage): boolean {
  return (
    a.label === b.label && (a.slot && b.slot ? a.slot.source === b.slot.source : a.uri === b.uri)
  )
}

export type MobileNativeChatImagePlace = {
  /** The image as its thumbnail has it now: a host image open while still being read gains its bytes here. */
  current: MobileNativeChatViewedImage
  previous: MobileNativeChatViewedImage | null
  next: MobileNativeChatViewedImage | null
}

export type MobileNativeChatImageSet = {
  add: (image: MobileNativeChatViewedImage, node: () => unknown) => () => void
  subscribe: (onChange: () => void) => () => void
  /** Changes whenever the set does. */
  version: () => number
  /** `image` as drawn now and the images either side of it in reading order, null at an end; null for an image outside the set. */
  place: (image: MobileNativeChatViewedImage) => MobileNativeChatImagePlace | null
}

/** The images a transcript has drawn, loaded or still loading, for the viewer to step through. */
export function createMobileNativeChatImageSet(): MobileNativeChatImageSet {
  const entries = new Set<Entry>()
  const listeners = new Set<() => void>()
  let version = 0
  const changed = (): void => {
    version += 1
    for (const listener of listeners) {
      listener()
    }
  }
  return {
    add: (image, node) => {
      const entry = { image, node }
      entries.add(entry)
      changed()
      return () => {
        entries.delete(entry)
        changed()
      }
    },
    subscribe: (onChange) => {
      listeners.add(onChange)
      return () => listeners.delete(onChange)
    },
    version: () => version,
    place: (image) => {
      const drawn = [...entries].sort(byReadingOrder).map((entry) => entry.image)
      const current =
        drawn.find((other) => other === image) ??
        drawn.find((other) => sameSlot(other, image)) ??
        drawn.find((other) => samePicture(other, image))
      if (!current) {
        return null
      }
      // An image that failed to load is not stepped to, but one that fails while open keeps its place so the reader can step away.
      const images = drawn.filter((other) => other === current || !other.failed)
      const at = images.indexOf(current)
      return { current, previous: images[at - 1] ?? null, next: images[at + 1] ?? null }
    }
  }
}
