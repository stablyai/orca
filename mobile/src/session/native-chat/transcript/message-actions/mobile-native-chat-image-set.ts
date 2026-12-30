import type { MobileNativeChatViewedImage } from './mobile-native-chat-row-overlays'
import { createListenerSet } from '../../../../../../src/shared/collections/listener-set'

type Entry = { image: MobileNativeChatViewedImage; node: () => unknown }
type Ordered = { compareDocumentPosition: (other: unknown) => number }

const DOCUMENT_POSITION_PRECEDING = 2
const DOCUMENT_POSITION_FOLLOWING = 4

// RN types thumbnails as native handles; in the web shell they are DOM nodes.
function isOrdered(node: unknown): node is Ordered {
  return (
    typeof node === 'object' &&
    node !== null &&
    'compareDocumentPosition' in node &&
    typeof node.compareDocumentPosition === 'function'
  )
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

// A redrawn row registers the same occurrence under a new slot; the same file elsewhere in the chat is another occurrence.
function sameOccurrence(a: MobileNativeChatViewedImage, b: MobileNativeChatViewedImage): boolean {
  return a.slot?.row !== undefined && a.slot.row === b.slot?.row && a.slot.source === b.slot.source
}

type MobileNativeChatImagePlace = {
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
  /** `image` as drawn now and the images either side of it in reading order, null at an end; null for an image outside the set, even when the same file is drawn elsewhere. */
  place: (image: MobileNativeChatViewedImage) => MobileNativeChatImagePlace | null
  /** `image` as its thumbnail last had it, for a row trimmed while its image is open: bytes that arrived stay on screen. */
  latest: (image: MobileNativeChatViewedImage) => MobileNativeChatViewedImage
  /** The element drawing `image` now, if any does. */
  node: (image: MobileNativeChatViewedImage) => unknown
  /** `image` could not be decoded: it is not stepped to until it loads. */
  fail: (image: MobileNativeChatViewedImage) => void
  /** The viewer loaded `image` after all, so it is stepped to again. */
  recover: (image: MobileNativeChatViewedImage) => void
}

/** The images a transcript has drawn, loaded or still loading, for the viewer to step through. */
export function createMobileNativeChatImageSet(): MobileNativeChatImageSet {
  const entries = new Set<Entry>()
  const listeners = createListenerSet()
  // Keyed by slot, so all are forgotten once no thumbnail or viewer holds the image.
  const latest = new WeakMap<object, MobileNativeChatViewedImage>()
  const undecodable = new WeakMap<object, string>()
  // Which of a row's drawings of one file a slot was, for finding it again after a redraw.
  const nth = new WeakMap<object, number>()
  const failed = (image: MobileNativeChatViewedImage): boolean =>
    image.failed === true ||
    (image.slot !== undefined && image.uri !== null && undecodable.get(image.slot) === image.uri)
  let version = 0
  const changed = (): void => {
    version += 1
    listeners.notify()
  }
  return {
    add: (image, node) => {
      const entry = { image, node }
      entries.add(entry)
      if (image.slot) {
        latest.set(image.slot, image)
      }
      changed()
      return () => {
        entries.delete(entry)
        changed()
      }
    },
    subscribe: listeners.subscribe,
    version: () => version,
    place: (image) => {
      const drawn = [...entries].sort(byReadingOrder).map((entry) => entry.image)
      const drawnNow =
        drawn.find((other) => other === image) ?? drawn.find((other) => sameSlot(other, image))
      const twins = drawn.filter((other) => sameOccurrence(other, drawnNow ?? image))
      if (drawnNow?.slot) {
        nth.set(drawnNow.slot, twins.indexOf(drawnNow))
      }
      const current = drawnNow ?? twins[(image.slot && nth.get(image.slot)) ?? 0]
      if (!current) {
        return null
      }
      // A redraw moved it to another slot: what the asked-for slot last showed is still this.
      if (image.slot) {
        latest.set(image.slot, current)
      }
      // An image that failed to load is not stepped to, but one that fails while open keeps its place so the reader can step away.
      const images = drawn.filter((other) => other === current || !failed(other))
      const at = images.indexOf(current)
      return { current, previous: images[at - 1] ?? null, next: images[at + 1] ?? null }
    },
    latest: (image) => (image.slot && latest.get(image.slot)) ?? image,
    node: (image) => {
      const drawn = [...entries]
      const entry =
        drawn.find((other) => other.image === image) ??
        drawn.find((other) => sameSlot(other.image, image))
      return entry?.node()
    },
    fail: (image) => {
      if (image.slot && image.uri !== null && undecodable.get(image.slot) !== image.uri) {
        undecodable.set(image.slot, image.uri)
        changed()
      }
    },
    recover: (image) => {
      if (image.slot && undecodable.delete(image.slot)) {
        changed()
      }
    }
  }
}
