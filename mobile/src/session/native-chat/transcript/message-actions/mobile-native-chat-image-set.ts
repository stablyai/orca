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

export type MobileNativeChatImageNeighbors = {
  previous: MobileNativeChatViewedImage | null
  next: MobileNativeChatViewedImage | null
}

export type MobileNativeChatImageSet = {
  add: (image: MobileNativeChatViewedImage, node: () => unknown) => () => void
  subscribe: (onChange: () => void) => () => void
  /** Changes whenever the set does. */
  version: () => number
  /** The images either side of `image` in reading order, null at an end; null for a lone image or one outside the set. */
  neighbors: (image: MobileNativeChatViewedImage) => MobileNativeChatImageNeighbors | null
}

/** The images a transcript has drawn, for the viewer to step through. */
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
    neighbors: (image) => {
      const images = [...entries].sort(byReadingOrder).map((entry) => entry.image)
      // A row redrawn while its image is open registers an equal image, not the same one.
      const exact = images.indexOf(image)
      const at =
        exact !== -1
          ? exact
          : images.findIndex((other) => other.uri === image.uri && other.label === image.label)
      if (at === -1 || images.length < 2) {
        return null
      }
      return { previous: images[at - 1] ?? null, next: images[at + 1] ?? null }
    }
  }
}
