import { clipboardHtmlMayHaveLinks } from '../../../../../shared/clipboard/clipboard-link-html'
import {
  anchorLabelText,
  findWholeWordLabel,
  formatMarkdownLink,
  isAlreadyMarkdownLinked,
  restoreNativeChatAnchorDestination,
  shouldLinkNativeChatLabel
} from '../../../../../shared/native-chat/links/native-chat-markdown-link-restore'

// A page dump with more links than this pastes as plain text rather than paying a long scan.
const MAX_PASTED_LINKS = 256

// Total characters label searches may pass over in one paste; short labels that only occur inside words would otherwise rescan the text per anchor.
const MAX_SEARCHED_CHARS = 2 * 1024 * 1024

// Hidden nodes never reach the plain text, so the alignment skips them.
function isHiddenNode(node: Node): boolean {
  if (node instanceof Element && node.matches('[hidden], script, style, template')) {
    return true
  }
  return (
    (node instanceof HTMLElement || node instanceof SVGElement) && node.style.display === 'none'
  )
}

// Nodes and characters the alignment may read before it falls back to findLabel.
const MAX_ALIGNED_WALK_NODES = 10_000
const MAX_ALIGNED_WALK_CHARS = 64 * 1024

// Match the intervening prose too: an earlier copy of the label may be plain text.
function alignedAnchorOffsets(
  doc: Document,
  anchors: NodeListOf<Element>,
  text: string
): Map<Node, number> | null {
  const anchorSet = new Set<Node>(anchors)
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  const offsets = new Map<Node, number>()
  const listMarker = /(?:\d{1,10}[.)]|[-•*])[ \t\u00a0]+/y
  const whitespace = /\s*/y
  const nonWhitespace = /\S*/y
  function skipWhitespace(value: string, from: number): number {
    whitespace.lastIndex = from
    whitespace.test(value)
    return whitespace.lastIndex
  }
  let at = 0
  let nodesLeft = MAX_ALIGNED_WALK_NODES
  let charsLeft = MAX_ALIGNED_WALK_CHARS
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (--nodesLeft < 0) {
      return null
    }
    if (isHiddenNode(node)) {
      // Park on the subtree's last node so nextNode() continues after it.
      let child = walker.lastChild()
      while (child) {
        child = walker.lastChild()
      }
      continue
    }
    if (node.nodeName === 'LI') {
      at = skipWhitespace(text, at)
      listMarker.lastIndex = at
      if (listMarker.test(text)) {
        at = listMarker.lastIndex
      }
    }
    if (anchorSet.has(node)) {
      at = skipWhitespace(text, at)
      // Markers the plain text adds (roman numerals, image alt text, checkboxes) shift the label.
      if (!text.startsWith(anchorLabelText(node), at)) {
        return null
      }
      offsets.set(node, at)
      if (offsets.size === anchorSet.size) {
        return offsets
      }
    }
    if (node.nodeType !== node.TEXT_NODE) {
      continue
    }
    const value = node.nodeValue ?? ''
    charsLeft -= value.length
    if (charsLeft < 0) {
      return null
    }
    for (let i = skipWhitespace(value, 0); i < value.length; i = skipWhitespace(value, i)) {
      at = skipWhitespace(text, at)
      nonWhitespace.lastIndex = i
      nonWhitespace.test(value)
      const wordEnd = nonWhitespace.lastIndex
      for (; i < wordEnd; i++, at++) {
        if (value.charCodeAt(i) !== text.charCodeAt(at)) {
          return null
        }
      }
    }
  }
  at = skipWhitespace(text, at)
  return at === text.length ? offsets : null
}

/** Rich-text copies keep their links as Markdown; the plain text otherwise stays as the source wrote it. */
export function withPastedLinks(text: string, html: string | null | undefined): string {
  if (!text || !html || !clipboardHtmlMayHaveLinks(html)) {
    return text
  }
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const anchors = doc.querySelectorAll('a[href], a[data-orca-bot-item]')
  if (anchors.length === 0 || anchors.length > MAX_PASTED_LINKS) {
    return text
  }
  const offsets = alignedAnchorOffsets(doc, anchors, text)
  let result = ''
  let cursor = 0
  const budget = { left: MAX_SEARCHED_CHARS }
  for (const anchor of anchors) {
    if (budget.left <= 0) {
      break
    }
    const label = anchorLabelText(anchor)
    let at = -1
    if (label) {
      at = offsets ? (offsets.get(anchor) ?? -1) : findWholeWordLabel(text, label, cursor, budget)
    }
    if (at < cursor) {
      continue
    }
    const end = at + label.length
    const resolved = restoreNativeChatAnchorDestination(
      anchor.getAttribute('href'),
      anchor.getAttribute('data-orca-bot-item')
    )
    // Unlinked anchors still advance the cursor, so a later label cannot match inside them.
    const linked =
      resolved !== null &&
      shouldLinkNativeChatLabel(label, resolved.destination, resolved.rawHref) &&
      // The plain flavor may already carry Markdown links.
      !isAlreadyMarkdownLinked(text, at, end)
    result +=
      text.slice(cursor, at) + (linked ? formatMarkdownLink(label, resolved.destination) : label)
    cursor = end
  }
  return result + text.slice(cursor)
}

/** Pasting one URL over selected words links them, as most message editors do. */
export function linkedSelectionText(selected: string, pasted: string): string | null {
  const href = pasted.trim()
  const resolved = restoreNativeChatAnchorDestination(href)
  if (
    !selected.trim() ||
    /[\r\n]/.test(selected) ||
    /\s/.test(href) ||
    !resolved ||
    restoreNativeChatAnchorDestination(selected.trim())
  ) {
    return null
  }
  return formatMarkdownLink(selected, resolved.destination)
}
