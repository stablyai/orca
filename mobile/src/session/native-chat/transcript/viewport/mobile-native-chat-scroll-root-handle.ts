import type { MobileNativeChatScrollMotion } from './mobile-native-chat-scroll-motion'
import type { MobileNativeChatScrollAnchoring } from './mobile-native-chat-scroll-anchoring'

export type MobileNativeChatRootPosition = {
  top: number
  followsEnd: boolean
  member?: string
  offset?: number
}

type Root = {
  id: string
  address: string
  owner: string
  node: HTMLElement
  content: Element
  position: MobileNativeChatRootPosition
  work: number | undefined
  nextWork: number | undefined
  lastMax: number
  lastClientHeight: number
  lastTop: number
  fresh: boolean
  motion: MobileNativeChatScrollMotion
  anchoring: MobileNativeChatScrollAnchoring
  detach: () => void
}
export type { Root as MobileNativeChatScrollRootHandle }

const owners = new WeakMap<Element, Root>()
const ROOT = 'data-chat-scroll-root'
export const mobileNativeChatScrollRootKey = (node: Element): string | undefined =>
  owners.get(node)?.id

/** The first viewport crossed from the requesting owner, never a deeper descendant's frame. */
export function mobileNativeChatScrollFrame(node: Element, within: Element): Element | undefined {
  let frame: Element | undefined
  for (let at: Element | null = node; at && at !== within; at = at.parentElement) {
    if (owners.has(at)) {
      frame = at
    }
  }
  return frame
}

const OVERFLOW_CLIP_RE = /hidden|clip|auto|scroll/
const MAX_OVERFLOW_CLIP_CACHE = 512
const classOverflowClipCache = new Map<string, boolean>()

function hasOverflowYClip(el: Element): boolean {
  if (el instanceof HTMLElement) {
    const inlineY = el.style.overflowY
    if (inlineY && OVERFLOW_CLIP_RE.test(inlineY)) {
      return true
    }
    // Inline overflow-y (e.g. visible/inherit) or overflow-x can interact with CSS rules under CSS Overflow L3.
    if (inlineY || el.style.overflowX) {
      return OVERFLOW_CLIP_RE.test(getComputedStyle(el).overflowY)
    }
    const cls = el.className
    if (typeof cls === 'string' && cls.length > 0) {
      const key = `${el.tagName}\0${cls}`
      const cached = classOverflowClipCache.get(key)
      if (cached !== undefined) {
        classOverflowClipCache.delete(key)
        classOverflowClipCache.set(key, cached)
        return cached
      }
      const clips = OVERFLOW_CLIP_RE.test(getComputedStyle(el).overflowY)
      if (classOverflowClipCache.size >= MAX_OVERFLOW_CLIP_CACHE) {
        const oldest = classOverflowClipCache.keys().next().value
        if (oldest !== undefined) {
          classOverflowClipCache.delete(oldest)
        }
      }
      classOverflowClipCache.set(key, clips)
      return clips
    }
  }
  return OVERFLOW_CLIP_RE.test(getComputedStyle(el).overflowY)
}

export function mobileNativeChatVisible(
  node: Element,
  root: Element,
  rootRect?: { top: number; bottom: number }
): boolean {
  const box = node.getBoundingClientRect()
  let { top, bottom } = rootRect ?? root.getBoundingClientRect()
  if (box.bottom <= top || box.top >= bottom) {
    return false
  }
  for (let at = node.parentElement; at; at = at.parentElement) {
    if (at === root) {
      continue
    }
    if (owners.has(at) || hasOverflowYClip(at)) {
      const clip = at.getBoundingClientRect()
      top = Math.max(top, clip.top)
      bottom = Math.min(bottom, clip.bottom)
      if (box.bottom <= top || box.top >= bottom) {
        return false
      }
    }
  }
  return box.bottom > top && box.top < bottom
}

const READING_PARTS = `[data-testid^="chat-member:"], [${ROOT}]`
const DIAGRAM = 'mermaid-block'
const WITH_DIAGRAMS = `${READING_PARTS}, [data-testid="${DIAGRAM}"]`

// A fold or inner scroller can absorb the block's growth without moving the outer text.
export function mobileNativeChatDiagramMovesRow(diagram: Element, row: Element): boolean {
  for (let at = diagram.parentElement; at && at !== row; at = at.parentElement) {
    // Open Markdown details clip their rounded corners but grow with their contents.
    if (
      owners.has(at) ||
      (hasOverflowYClip(at) && at.getAttribute('data-testid') !== 'markdown-details')
    ) {
      return false
    }
  }
  return true
}

export const mobileNativeChatDiagram = (node: Element): boolean =>
  node.getAttribute('data-testid') === DIAGRAM

export function mobileNativeChatReadingParts(
  root: Element,
  rootRect?: { top: number; bottom: number },
  diagrams?: Element[]
): Element[] {
  const selector = diagrams ? WITH_DIAGRAMS : READING_PARTS
  const parts: Element[] = []
  root.querySelectorAll(selector).forEach((part) => {
    if (diagrams && mobileNativeChatDiagram(part)) {
      diagrams.push(part)
    } else {
      parts.push(part)
    }
  })
  if (parts.length === 0) {
    return parts
  }
  const rect = rootRect ?? root.getBoundingClientRect()
  return Array.from(
    new Set(parts.map((part) => mobileNativeChatScrollFrame(part, root) ?? part))
  ).filter((part) => mobileNativeChatVisible(part, root, rect))
}

export { owners as mobileNativeChatScrollRootOwners, ROOT as mobileNativeChatScrollRootAttribute }

export function mobileNativeChatScrollRootMember(
  root: Root,
  position = root.position
): Element | undefined {
  return position?.member
    ? Array.from(root.node.querySelectorAll('[data-testid]')).find(
        (part) =>
          part.getAttribute('data-testid') === position.member &&
          !mobileNativeChatScrollFrame(part, root.node)
      )
    : undefined
}

export function mobileNativeChatScrollRootShift(root: Root): number {
  const position = root.position
  const member = mobileNativeChatScrollRootMember(root, position)
  return member && position?.offset !== undefined
    ? member.getBoundingClientRect().top -
        root.node.getBoundingClientRect().top -
        position.offset +
        root.node.scrollTop -
        position.top
    : 0
}

/** A disclosure owns its own segment anywhere in an address, its `key:part` leaves, and all below. */
export function mobileNativeChatDisclosureOwns(key: string, address: string): boolean {
  for (let at = address.indexOf(key); at >= 0; at = address.indexOf(key, at + 1)) {
    const next = address[at + key.length]
    if (
      (at === 0 || address[at - 1] === '/') &&
      (next === undefined || next === '/' || next === ':')
    ) {
      return true
    }
  }
  return false
}

export function mobileNativeChatRootsDeepestFirst(roots: Iterable<Root>) {
  return Array.from(roots)
    .map((root, index) => {
      let depth = 0
      for (let node = root.node.parentElement; node; node = node.parentElement) {
        depth += 1
      }
      return { root, depth, index }
    })
    .sort((a, b) => b.depth - a.depth || a.index - b.index)
}
