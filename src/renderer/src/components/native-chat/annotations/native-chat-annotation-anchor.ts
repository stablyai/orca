import {
  serializeVisibleRangeText,
  trimZeroOverlapFormulaEndpoints
} from '../../../../../shared/markdown/markdown-math-selection'
import { formulaHasVisibleOverlap } from '../../../../../shared/markdown/markdown-math-overlap'
import {
  createStyleCaches,
  isSelectableElement,
  type StyleCaches
} from '../../../../../shared/native-chat/input/quotes/selection-dom-visibility'
import { readNativeChatQuotableSelection } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'

export type NativeChatAnnotationAnchor = {
  quote: string
  messageId: string
  startOffset: number
  endOffset?: number
}

const SOURCE_SELECTOR = '[data-native-chat-quote-source]'
const MESSAGE_SELECTOR = '[data-native-chat-annotation-message-id], [data-native-chat-message-id]'
const UNSELECTABLE_SELECTOR = '[data-native-chat-secret], .select-none'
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

function isSelectableText(node: Text, caches: StyleCaches): boolean {
  const element = node.parentElement
  return (
    element !== null &&
    element.closest(UNSELECTABLE_SELECTOR) === null &&
    isSelectableElement(element, caches)
  )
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
  const raw = bounded.toString()
  const trimStart = raw.length - raw.trimStart().length
  const trimEnd = raw.length - raw.trimEnd().length
  const prefix = root.ownerDocument.createRange()
  prefix.selectNodeContents(source)
  prefix.setEnd(bounded.startContainer, bounded.startOffset)
  let baseOffset = prefix.toString().length
  for (const previous of messageSources(root, message)) {
    if (previous === source) {
      break
    }
    baseOffset += previous.textContent?.length ?? 0
  }
  const startOffset = baseOffset + trimStart
  const endOffset = baseOffset + raw.length - trimEnd
  if (endOffset <= startOffset) {
    return null
  }
  return raw.trim() === quote && endOffset - startOffset === quote.length
    ? { quote, messageId, startOffset }
    : { quote, messageId, startOffset, endOffset }
}

function rangeInSource(source: Element, offset: number, length: number): Range | null {
  const document = source.ownerDocument
  const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let position = 0
  let started = false
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) {
      continue
    }
    const end = position + node.length
    if (!started && offset < end) {
      range.setStart(node, offset - position)
      started = true
    }
    if (started && offset + length <= end) {
      range.setEnd(node, offset + length - position)
      const startFormula = range.startContainer.parentElement?.closest(MATH_SELECTOR)
      if (startFormula && source.contains(startFormula)) {
        const before = document.createRange()
        before.selectNodeContents(source)
        before.setEndBefore(startFormula)
        if (before.toString().length === offset) {
          range.setStartBefore(startFormula)
        }
      }
      const endFormula = range.endContainer.parentElement?.closest(MATH_SELECTOR)
      if (endFormula && source.contains(endFormula)) {
        const through = document.createRange()
        through.selectNodeContents(source)
        through.setEndAfter(endFormula)
        if (through.toString().length === offset + length) {
          range.setEndAfter(endFormula)
        }
      }
      return range
    }
    position = end
  }
  return null
}

export function resolveNativeChatAnnotationRange(
  root: HTMLElement,
  anchor: NativeChatAnnotationAnchor
): Range | null {
  if (
    !anchor.quote ||
    !Number.isSafeInteger(anchor.startOffset) ||
    anchor.startOffset < 0 ||
    (anchor.endOffset !== undefined &&
      (!Number.isSafeInteger(anchor.endOffset) || anchor.endOffset <= anchor.startOffset))
  ) {
    return null
  }
  const length =
    anchor.endOffset !== undefined ? anchor.endOffset - anchor.startOffset : anchor.quote.length
  const messages = Array.from(root.querySelectorAll(MESSAGE_SELECTOR))
  if (root.matches(MESSAGE_SELECTOR)) {
    messages.unshift(root)
  }
  for (const message of messages) {
    if (messageIdForAnnotation(message) !== anchor.messageId) {
      continue
    }
    let offset = anchor.startOffset
    for (const source of messageSources(root, message)) {
      const text = source.textContent ?? ''
      if (offset < text.length) {
        if (offset + length > text.length) {
          return null
        }
        // A changed reply must not move a note to another copy of the same words.
        if (anchor.endOffset === undefined) {
          return text.slice(offset, offset + length) === anchor.quote
            ? rangeInSource(source, offset, length)
            : null
        }
        const candidate = rangeInSource(source, offset, length)
        return candidate && serializeVisibleRangeText(candidate, root).trim() === anchor.quote
          ? candidate
          : null
      }
      offset -= text.length
    }
  }
  return null
}
