import {
  serializeVisibleRangeText,
  trimZeroOverlapFormulaEndpoints
} from '../../../../../shared/markdown/markdown-math-selection'
import { formulaHasVisibleOverlap } from '../../../../../shared/markdown/markdown-math-overlap'
import {
  createStyleCaches,
  enclosingClosedDetailsBody,
  firstDirectSummary,
  isClosedDetails,
  isHiddenLeaf,
  isSelectableElement,
  type StyleCaches
} from '../../../../../shared/native-chat/input/quotes/selection-dom-visibility'
import { readNativeChatQuotableSelection } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import {
  EXCLUDED_SELECTOR,
  UNSELECTABLE_SELECTOR,
  isInterBlockWhitespace,
  offsetInStableSegments,
  rangeInStableSegments,
  stableSegmentsText,
  stableSourceSegments
} from './native-chat-annotation-anchor-segments'
import {
  normalizeAnnotationWhitespace,
  resolveFallbackAnnotationRange,
  type AnnotationSourceEntry
} from './native-chat-annotation-anchor-match'

export type NativeChatAnnotationAnchor = {
  quote: string
  messageId: string
  startOffset: number
  endOffset?: number
  detailsIndex?: number
}

const SOURCE_SELECTOR = '[data-native-chat-quote-source]'
const MESSAGE_SELECTOR = '[data-native-chat-annotation-message-id], [data-native-chat-message-id]'
const MATH_SELECTOR = '[data-math-source]'

function messageIdForAnnotation(message: Element): string | null {
  return (
    message.getAttribute('data-native-chat-annotation-message-id') ??
    message.getAttribute('data-native-chat-message-id')
  )
}

function messageSources(root: HTMLElement, message: Element): Element[] {
  const sources = Array.from(message.querySelectorAll(SOURCE_SELECTOR))
  if (message.matches(SOURCE_SELECTOR)) {
    sources.unshift(message)
  }
  return sources.filter(
    (source) => root.contains(source) && source.closest(MESSAGE_SELECTOR) === message
  )
}

function findAnnotationMessages(root: HTMLElement, messageId: string): Element[] {
  const messages = Array.from(root.querySelectorAll(MESSAGE_SELECTOR))
  if (root.matches(MESSAGE_SELECTOR)) {
    messages.unshift(root)
  }
  return messages.filter((message) => messageIdForAnnotation(message) === messageId)
}

export function hasNativeChatAnnotationMessage(root: HTMLElement, messageId: string): boolean {
  return messageId.length > 0 && findAnnotationMessages(root, messageId).length > 0
}

function isSelectableText(node: Text, caches: StyleCaches): boolean {
  const element = node.parentElement
  if (
    element === null ||
    element.closest(UNSELECTABLE_SELECTOR) !== null ||
    !isSelectableElement(element, caches)
  ) {
    return false
  }
  const formula = element.closest(MATH_SELECTOR)
  if (formula) {
    return !isHiddenLeaf(formula, caches)
  }
  return (
    element.closest(EXCLUDED_SELECTOR) === null &&
    !isHiddenLeaf(element, caches) &&
    !isInterBlockWhitespace(node, element, caches)
  )
}

function selectedTextNodes(range: Range, caches: StyleCaches): Text[] {
  const container = range.commonAncestorContainer
  if (container instanceof Text) {
    return isSelectableText(container, caches) ? [container] : []
  }
  const walker = container.ownerDocument?.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  for (let node = walker?.nextNode(); node; node = walker?.nextNode()) {
    if (!(node instanceof Text) || !range.intersectsNode(node)) {
      continue
    }
    const start = node === range.startContainer ? range.startOffset : 0
    const end = node === range.endContainer ? range.endOffset : node.length
    if (end > start && isSelectableText(node, caches)) {
      nodes.push(node)
    }
  }
  return nodes
}

function expandFormulaEndpoints(range: Range, source: Element): void {
  const startElement =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement
  const startFormula = startElement?.closest(MATH_SELECTOR)
  if (
    startFormula &&
    source.contains(startFormula) &&
    formulaHasVisibleOverlap(range, startFormula)
  ) {
    range.setStartBefore(startFormula)
  }
  const endElement =
    range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement
  const endFormula = endElement?.closest(MATH_SELECTOR)
  if (endFormula && source.contains(endFormula) && formulaHasVisibleOverlap(range, endFormula)) {
    range.setEndAfter(endFormula)
  }
}

export function readNativeChatAnnotationAnchor(
  root: HTMLElement,
  range?: Range
): NativeChatAnnotationAnchor | null {
  const selected = range ?? readNativeChatQuotableSelection(root)?.range
  if (!selected || selected.collapsed || !root.contains(selected.commonAncestorContainer)) {
    return null
  }
  const caches = createStyleCaches()
  const nodes = selectedTextNodes(selected, caches)
  const first = nodes[0]
  const last = nodes.at(-1)
  const source = first?.parentElement?.closest(SOURCE_SELECTOR)
  const message = source?.closest(MESSAGE_SELECTOR)
  const messageId = message ? messageIdForAnnotation(message) : null
  if (
    !first ||
    !last ||
    !source ||
    !message ||
    !messageId ||
    !root.contains(message) ||
    nodes.some(
      (node) =>
        node.parentElement?.closest(SOURCE_SELECTOR) !== source ||
        node.parentElement?.closest(MESSAGE_SELECTOR) !== message
    )
  ) {
    return null
  }
  // A triple-click can end past the reply, inside a timestamp that cannot be selected.
  const bounded = selected.cloneRange()
  bounded.setStart(first, first === selected.startContainer ? selected.startOffset : 0)
  bounded.setEnd(last, last === selected.endContainer ? selected.endOffset : last.length)
  const formulaTrim = trimZeroOverlapFormulaEndpoints(bounded)
  if (formulaTrim?.empty) {
    return null
  }
  if (formulaTrim) {
    bounded.setStart(formulaTrim.startNode, formulaTrim.startOffset)
    bounded.setEnd(formulaTrim.endNode, formulaTrim.endOffset)
  }
  expandFormulaEndpoints(bounded, source)
  const quote = serializeVisibleRangeText(bounded, root).trim()
  if (!quote) {
    return null
  }
  // A fold outside this passage contributes only its summary, open or closed.
  const fold = first.parentElement?.closest('details')
  const details =
    fold && message.contains(fold) && !firstDirectSummary(fold, caches)?.contains(first)
      ? fold
      : undefined
  const segments = stableSourceSegments(source, caches, details)
  const stableText = stableSegmentsText(segments)
  const localStart = offsetInStableSegments(
    root.ownerDocument,
    segments,
    bounded.startContainer,
    bounded.startOffset,
    'start'
  )
  const localEnd = offsetInStableSegments(
    root.ownerDocument,
    segments,
    bounded.endContainer,
    bounded.endOffset,
    'end'
  )
  const raw = stableText.slice(localStart, localEnd)
  const trimStart = raw.length - raw.trimStart().length
  const trimEnd = raw.length - raw.trimEnd().length
  let baseOffset = 0
  for (const previous of messageSources(root, message)) {
    if (previous === source) {
      break
    }
    baseOffset += stableSegmentsText(stableSourceSegments(previous, caches, details)).length
  }
  const startOffset = baseOffset + localStart + trimStart
  const endOffset = baseOffset + localEnd - trimEnd
  if (endOffset <= startOffset) {
    return null
  }
  const anchor: NativeChatAnnotationAnchor = { quote, messageId, startOffset }
  if (raw.trim() !== quote || endOffset - startOffset !== quote.length) {
    anchor.endOffset = endOffset
  }
  if (details) {
    anchor.detailsIndex = Array.from(message.querySelectorAll('details')).indexOf(details)
  }
  return anchor
}

export function resolveNativeChatAnnotationRange(
  root: HTMLElement,
  anchor: NativeChatAnnotationAnchor
): Range | null {
  if (
    !anchor.quote.trim() ||
    !Number.isSafeInteger(anchor.startOffset) ||
    anchor.startOffset < 0 ||
    (anchor.endOffset !== undefined &&
      (!Number.isSafeInteger(anchor.endOffset) || anchor.endOffset <= anchor.startOffset))
  ) {
    return null
  }
  const length =
    anchor.endOffset !== undefined ? anchor.endOffset - anchor.startOffset : anchor.quote.length
  const caches = createStyleCaches()
  for (const message of findAnnotationMessages(root, anchor.messageId)) {
    const details =
      anchor.detailsIndex === undefined
        ? undefined
        : message.querySelectorAll('details')[anchor.detailsIndex]
    if (
      anchor.detailsIndex !== undefined &&
      (!details || isClosedDetails(details) || enclosingClosedDetailsBody(details, caches))
    ) {
      continue
    }
    const entries: AnnotationSourceEntry[] = []
    let baseOffset = 0
    for (const source of messageSources(root, message)) {
      const segments = stableSourceSegments(source, caches, details)
      const text = stableSegmentsText(segments)
      const localOffset = anchor.startOffset - baseOffset
      if (
        localOffset >= 0 &&
        localOffset + length <= text.length &&
        (anchor.endOffset !== undefined ||
          text.slice(localOffset, localOffset + length) === anchor.quote)
      ) {
        const candidate = rangeInStableSegments(source, segments, localOffset, length)
        if (
          candidate &&
          (!details || details.contains(candidate.startContainer)) &&
          serializeVisibleRangeText(candidate, root).trim() === anchor.quote
        ) {
          return candidate
        }
      }
      entries.push({ source, segments, text, baseOffset })
      baseOffset += text.length
    }
    // Older anchors have no details index. A hidden copy makes an offset change ambiguous.
    if (
      !details &&
      Array.from(message.querySelectorAll('details:not([open])')).some((closed) =>
        normalizeAnnotationWhitespace(closed.textContent ?? '').includes(
          normalizeAnnotationWhitespace(anchor.quote)
        )
      )
    ) {
      continue
    }
    const fallback = resolveFallbackAnnotationRange(
      root,
      entries,
      anchor.quote,
      anchor.startOffset,
      details
    )
    if (fallback) {
      return fallback
    }
  }
  return null
}
