import { clipboardHtmlMayHaveLinks } from '#shared/clipboard/clipboard-link-html'

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
// A page dump with more links than this pastes as plain text rather than paying a long scan.
const MAX_PASTED_LINKS = 256

function linkUrl(href: string): URL | null {
  try {
    const url = new URL(href)
    return LINK_PROTOCOLS.has(url.protocol) ? url : null
  } catch {
    return null
  }
}

// URL parsing trims only leading and trailing C0 controls and ASCII space. A leading Unicode space
// or control would make the URL fail to parse, so it is padding; a trailing one is encoded into the link.
const LEADING_URL_PADDING = /^[\s\p{Cc}]+/u

function trimUrlPadding(href: string): string {
  let end = href.length
  while (end > 0 && href.charCodeAt(end - 1) <= 0x20) {
    end--
  }
  return href.slice(0, end).replace(LEADING_URL_PADDING, '')
}

function markdownLink(label: string, href: string): string {
  const escapedLabel = label.replace(/[\\[\]]/g, '\\$&')
  const destination = href
    .replace(/\s/g, encodeURIComponent)
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
  return `[${escapedLabel}](${destination})`
}

const WORD_CHAR = /[\p{L}\p{N}_]/u
// Total characters label searches may pass over in one paste; short labels that only occur inside words would otherwise rescan the text per anchor.
const MAX_SEARCHED_CHARS = 2 * 1024 * 1024

/** The label's next whole-word occurrence, so a short label cannot land inside a longer word. */
function findLabel(text: string, label: string, from: number, budget: { left: number }): number {
  const startsWord = WORD_CHAR.test(label[0])
  const endsWord = WORD_CHAR.test(label.at(-1) ?? '')
  for (let start = from; budget.left > 0;) {
    const at = text.indexOf(label, start)
    budget.left -= (at === -1 ? text.length : at + 1) - start
    if (at === -1) {
      return -1
    }
    const end = at + label.length
    if (
      !(startsWord && at > 0 && WORD_CHAR.test(text[at - 1])) &&
      !(endsWord && end < text.length && WORD_CHAR.test(text[end]))
    ) {
      return at
    }
    start = at + 1
  }
  return -1
}

// Nodes and characters the alignment may read before it falls back to findLabel.
const MAX_ALIGNED_WALK_NODES = 10_000
const MAX_ALIGNED_WALK_CHARS = 64 * 1024

// Prune the clipboard copy before reading textContent so both matching paths see the same labels.
function visibleAnchors(doc: Document): Element[] {
  const anchors = doc.querySelectorAll('a[href]')
  if (anchors.length === 0 || anchors.length > MAX_PASTED_LINKS) {
    return []
  }
  const hidden = '[hidden], script, style, template'
  // CSS escapes can spell display without its literal name. Skip ordinary color-only styles.
  const candidates = doc.querySelectorAll(`${hidden}, [style*="display" i], [style*="\\\\"]`)
  if (candidates.length > MAX_ALIGNED_WALK_NODES) {
    return []
  }
  for (const node of candidates) {
    const display =
      node instanceof HTMLElement || node instanceof SVGElement ? node.style.display : ''
    // An inline display overrides the hidden attribute.
    if (display === 'none' || (!display && node.matches(hidden))) {
      node.remove()
    }
  }
  return Array.from(anchors).filter((anchor) => anchor.isConnected)
}

function anchorLabel(anchor: Node): string {
  return (anchor.textContent ?? '').replace(/\s+/g, ' ').trim()
}

const NO_BREAK_SPACE = /[\u00a0\u202f]/

/** Same length as the input, so offsets found in the result also address the original. */
function foldNoBreakSpaces(value: string): string {
  return value.replace(/[\u00a0\u202f]/g, ' ')
}

// Match the intervening prose too: an earlier copy of the label may be plain text.
function alignedAnchorOffsets(
  doc: Document,
  anchors: readonly Element[],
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
      const label = anchorLabel(node)
      // A clipboard can preserve the no-break spaces that anchorLabel folded into spaces.
      if (foldNoBreakSpaces(text.slice(at, at + label.length)) !== label) {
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

/** Each anchor's offset in document order, or -1 when its label is not found after the previous one. */
function offsetsInOrder(
  anchors: readonly Element[],
  find: (label: string, from: number, anchor: Element) => number
): number[] {
  let from = 0
  return anchors.map((anchor) => {
    const label = anchorLabel(anchor)
    const at = label ? find(label, from, anchor) : -1
    if (at >= 0) {
      from = at + label.length
    }
    return at
  })
}

// Without aligned prose, take the next occurrence of each label.
function searchedAnchorOffsets(anchors: readonly Element[], text: string): number[] {
  const budget = { left: MAX_SEARCHED_CHARS }
  const ordinary = offsetsInOrder(anchors, (label, from) => findLabel(text, label, from, budget))
  if (!NO_BREAK_SPACE.test(text)) {
    return ordinary
  }
  const foldedText = foldNoBreakSpaces(text)
  const foldedBudget = { left: MAX_SEARCHED_CHARS }
  // Separate budgets: failed lookups of one kind must not use up another search.
  const exactBudget = { left: MAX_SEARCHED_CHARS }
  const labelBudget = { left: MAX_SEARCHED_CHARS }
  const spacingAware = offsetsInOrder(anchors, (label, from, anchor) => {
    const nearest = findLabel(foldedText, label, from, foldedBudget)
    const literal = anchor.textContent?.trim() ?? ''
    const exact = foldNoBreakSpaces(literal) === label ? literal : label
    if (nearest < 0 || text.startsWith(exact, nearest)) {
      return nearest
    }
    // Prefer the label's own spacing over a differently spaced occurrence.
    let at = findLabel(text, exact, nearest, exactBudget)
    if (at < 0 && exact !== label) {
      // The clipboard may have turned the label's no-break spaces into ordinary ones.
      at = findLabel(text, label, nearest, labelBudget)
    }
    return at < 0 ? nearest : at
  })
  // An exact match further on can skip past other links; never drop one the ordinary search keeps.
  return ordinary.every((at, index) => at < 0 || spacingAware[index] >= 0) ? spacingAware : ordinary
}

/** Rich-text copies keep their links as Markdown; the plain text otherwise stays as the source wrote it. */
export function withPastedLinks(text: string, html: string | null | undefined): string {
  if (!text || !html || !clipboardHtmlMayHaveLinks(html)) {
    return text
  }
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const anchors = visibleAnchors(doc)
  if (anchors.length === 0) {
    return text
  }
  const aligned = alignedAnchorOffsets(doc, anchors, text)
  const offsets = aligned
    ? anchors.map((anchor) => aligned.get(anchor) ?? -1)
    : searchedAnchorOffsets(anchors, text)
  let result = ''
  let cursor = 0
  for (const [index, anchor] of anchors.entries()) {
    const at = offsets[index]
    const labelLength = anchorLabel(anchor).length
    if (labelLength === 0 || at < cursor) {
      continue
    }
    const end = at + labelLength
    const label = text.slice(at, end)
    const href = trimUrlPadding(anchor.getAttribute('href') ?? '')
    const url = linkUrl(href)
    // Unlinked anchors still advance the cursor, so a later label cannot match inside them.
    const linked =
      url &&
      // Copied code must stay as written.
      !anchor.closest('pre') &&
      label !== href &&
      label !== url.href &&
      `mailto:${label}` !== href &&
      // The plain flavor may already carry Markdown links.
      !(text[at - 1] === '[' && text.startsWith('](', end))
    result += text.slice(cursor, at) + (linked ? markdownLink(label, href) : label)
    cursor = end
  }
  return result + text.slice(cursor)
}

/** Pasting one URL over selected words links them, as most message editors do. */
export function linkedSelectionText(selected: string, pasted: string): string | null {
  const href = pasted.trim()
  if (
    !selected.trim() ||
    /[\r\n]/.test(selected) ||
    /\s/.test(href) ||
    !linkUrl(href) ||
    linkUrl(selected.trim())
  ) {
    return null
  }
  return markdownLink(selected, href)
}
