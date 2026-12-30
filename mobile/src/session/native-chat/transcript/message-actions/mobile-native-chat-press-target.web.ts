import type { GestureResponderEvent } from 'react-native'
import {
  MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR,
  MOBILE_MARKDOWN_BLOCKS_ATTR,
  MOBILE_MARKDOWN_SOURCE_LINES_ATTR
} from '../../../../components/markdown/mobile-markdown-blocks-marker'
import type {
  MessageSourceLines,
  MobileNativeChatQuoteTarget
} from './mobile-native-chat-message-quote'

const BLOCKS_SELECTOR = `[${MOBILE_MARKDOWN_BLOCKS_ATTR}]`
const SOURCE_LINES_SELECTOR = `[${MOBILE_MARKDOWN_SOURCE_LINES_ATTR}]`

type LeafBlockEntry = {
  element: Element
  root: Element
}

function toElement(node: unknown): Element | null {
  if (node instanceof Element) {
    return node
  }
  if (node instanceof Node) {
    return node.parentElement
  }
  return null
}

function verticalRatioIn(container: Element | null, clientY?: number): number | undefined {
  if (!container || typeof clientY !== 'number' || !Number.isFinite(clientY)) {
    return undefined
  }
  const rect = container.getBoundingClientRect()
  if (rect.height <= 0) {
    return undefined
  }
  return Math.min(1, Math.max(0, (clientY - rect.top) / rect.height))
}

function parseSourceLinesAttr(element: Element, root: Element): MessageSourceLines | undefined {
  const raw = element.getAttribute(MOBILE_MARKDOWN_SOURCE_LINES_ATTR)
  if (!raw) {
    return undefined
  }
  const match = /^(\d+):(\d+)$/.exec(raw)
  if (!match) {
    return undefined
  }
  const startLine = Number(match[1])
  const endLine = Number(match[2])
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || endLine <= startLine) {
    return undefined
  }
  // Require an explicit valid block offset on the owning root so transformed blocks fall back to pressedText.
  const rawOffset = root.getAttribute(MOBILE_MARKDOWN_BLOCK_OFFSET_ATTR)
  if (rawOffset === null || !/^\d+$/.test(rawOffset)) {
    return undefined
  }
  const blockStartOffset = Number(rawOffset)
  if (!Number.isSafeInteger(blockStartOffset)) {
    return undefined
  }
  return {
    startLine,
    endLine,
    blockStartOffset
  }
}

function collectRoots(targetEl: Element | null, containerEl: Element | null): Element[] {
  if (containerEl) {
    const found = [...containerEl.querySelectorAll(BLOCKS_SELECTOR)]
    if (found.length > 0) {
      return found
    }
    if (containerEl.matches(BLOCKS_SELECTOR)) {
      return [containerEl]
    }
  }
  const closest = targetEl?.closest(BLOCKS_SELECTOR) ?? null
  return closest ? [closest] : []
}

function collectEntriesInNode(
  node: Element,
  root: Element,
  entries: LeafBlockEntry[],
  insideMarkedWrapper: boolean
): void {
  if ((node.textContent ?? '').trim().length === 0) {
    return
  }
  const isMarked = node.matches(SOURCE_LINES_SELECTOR)
  const hasMarkedDescendant = node.querySelector(SOURCE_LINES_SELECTOR) !== null
  if (isMarked && !hasMarkedDescendant) {
    entries.push({ element: node, root })
    return
  }
  if (isMarked || hasMarkedDescendant) {
    const nextInsideMarked = insideMarkedWrapper || isMarked
    for (const child of node.children) {
      collectEntriesInNode(child, root, entries, nextInsideMarked)
    }
    return
  }
  // Retain unmarked block subtrees beside marked paragraphs (e.g. tables inside blockquotes),
  // while skipping inline markers/bullets that live inside a marked list-item wrapper.
  if (!insideMarkedWrapper) {
    entries.push({ element: node, root })
  }
}

function collectLeafEntries(roots: readonly Element[]): LeafBlockEntry[] {
  const entries: LeafBlockEntry[] = []
  for (const root of roots) {
    for (const child of root.children) {
      collectEntriesInNode(child, root, entries, false)
    }
  }
  return entries
}

function closestEntryByY(entries: readonly LeafBlockEntry[], clientY: number): number {
  let bestIndex = 0
  let bestDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < entries.length; i += 1) {
    const rect = entries[i].element.getBoundingClientRect()
    const distance =
      clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0
    if (distance < bestDistance) {
      bestDistance = distance
      bestIndex = i
    }
  }
  return bestIndex
}

function findHitEntryIndex(
  entries: readonly LeafBlockEntry[],
  roots: readonly Element[],
  targetEl: Element | null,
  clientY?: number
): { index: number; element: Element; root: Element } | null {
  if (!targetEl) {
    return null
  }
  const owningRoot = targetEl.closest(BLOCKS_SELECTOR)
  if (!owningRoot || !roots.includes(owningRoot)) {
    return null
  }
  // Deepest marked leaf wins; a marked wrapper (e.g. list item with nested children) resolves to its nearest leaf.
  const marked = targetEl.closest(SOURCE_LINES_SELECTOR)
  if (marked && owningRoot.contains(marked)) {
    const exactIndex = entries.findIndex((entry) => entry.element === marked)
    if (exactIndex !== -1) {
      return { index: exactIndex, element: marked, root: owningRoot }
    }
    const contained = entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => marked.contains(entry.element))
    if (contained.length === 0) {
      return null
    }
    const picked =
      typeof clientY === 'number' && Number.isFinite(clientY) && contained.length > 1
        ? contained[
            closestEntryByY(
              contained.map(({ entry }) => entry),
              clientY
            )
          ]
        : contained[0]
    return { index: picked.index, element: picked.entry.element, root: picked.entry.root }
  }
  const indexByElement = new Map<Element, number>(
    entries.map((entry, index) => [entry.element, index])
  )
  for (
    let cursor: Element | null = targetEl;
    cursor && cursor !== owningRoot;
    cursor = cursor.parentElement
  ) {
    const index = indexByElement.get(cursor)
    if (index !== undefined) {
      return { index, element: cursor, root: owningRoot }
    }
  }
  return null
}

/** Resolves the pressed paragraph index, text, and source line range across all markdown roots in a bubble. */
export function readPressQuoteTargetFromDom(
  target: unknown,
  container: unknown,
  clientY?: number
): MobileNativeChatQuoteTarget | undefined {
  const targetEl = toElement(target)
  const containerEl = toElement(container)
  const roots = collectRoots(targetEl, containerEl)
  const verticalRatio = verticalRatioIn(containerEl ?? roots[0] ?? null, clientY)
  if (roots.length === 0) {
    return verticalRatio !== undefined ? { verticalRatio } : undefined
  }
  const entries = collectLeafEntries(roots)
  if (entries.length === 0) {
    return verticalRatio !== undefined ? { verticalRatio } : undefined
  }
  const hit = findHitEntryIndex(entries, roots, targetEl, clientY)
  if (hit) {
    const pressedText = hit.element.textContent?.trim() || undefined
    const sourceLines = parseSourceLinesAttr(hit.element, hit.root)
    return {
      paragraphIndex: hit.index,
      ...(pressedText ? { pressedText } : {}),
      ...(sourceLines ? { sourceLines } : {}),
      ...(verticalRatio !== undefined ? { verticalRatio } : {})
    }
  }
  if (typeof clientY === 'number' && Number.isFinite(clientY)) {
    const index = closestEntryByY(entries, clientY)
    const entry = entries[index]
    const pressedText = entry.element.textContent?.trim() || undefined
    const sourceLines = parseSourceLinesAttr(entry.element, entry.root)
    return {
      paragraphIndex: index,
      ...(pressedText ? { pressedText } : {}),
      ...(sourceLines ? { sourceLines } : {}),
      ...(verticalRatio !== undefined ? { verticalRatio } : {})
    }
  }
  return verticalRatio !== undefined ? { verticalRatio } : undefined
}

function readClientY(event?: GestureResponderEvent): number | undefined {
  const native = event?.nativeEvent
  if (!native) {
    return undefined
  }
  if (
    'clientY' in native &&
    typeof native.clientY === 'number' &&
    Number.isFinite(native.clientY)
  ) {
    return native.clientY
  }
  if (typeof native.pageY === 'number' && Number.isFinite(native.pageY)) {
    return native.pageY - (typeof window !== 'undefined' ? window.scrollY : 0)
  }
  return undefined
}

/** Reads the pressed paragraph target from a web/WebView long-press event. */
export function readMobileNativeChatPressQuoteTarget(
  event?: GestureResponderEvent,
  containerHeight?: number
): MobileNativeChatQuoteTarget | undefined {
  const fromDom = readPressQuoteTargetFromDom(
    toElement(event?.target) ?? event?.nativeEvent?.target,
    event?.currentTarget,
    readClientY(event)
  )
  if (fromDom) {
    return fromDom
  }
  const locationY = event?.nativeEvent?.locationY
  if (
    typeof locationY === 'number' &&
    Number.isFinite(locationY) &&
    typeof containerHeight === 'number' &&
    containerHeight > 0
  ) {
    return { verticalRatio: Math.min(1, Math.max(0, locationY / containerHeight)) }
  }
  return undefined
}
