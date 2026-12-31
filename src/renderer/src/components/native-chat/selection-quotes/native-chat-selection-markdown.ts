import type { AlignType, Heading, ListItem, Nodes, Paragraph, PhrasingContent, Table } from 'mdast'
import { formulaHasVisibleOverlap } from '#shared/markdown/markdown-math-overlap'
import { HIDDEN_SELECTOR } from '#shared/markdown/markdown-math-selection'
import {
  createStyleCaches,
  elementPreservesNewlines,
  isOwnSubtreeHidden,
  LINE_BLOCK_TAGS
} from '#shared/native-chat/input/quotes/selection-dom-visibility'
import {
  CODE_BLOCK_SELECTOR,
  IMAGE_SOURCE_ATTRIBUTE,
  rawText,
  selectedChildren,
  selectedText,
  selectionScope,
  visibleRange,
  type SelectionWalk as Walk
} from './native-chat-selection-scope'
import {
  FOOTNOTE_BACK_SELECTOR,
  footnoteIdentifier,
  imageNodes,
  linkNodes,
  markNodes,
  toFlow,
  toPhrasing,
  trimLines,
  type FlowContent
} from './native-chat-selection-markdown-tree'

const HEADING_DEPTHS: Record<string, Heading['depth']> = {
  H1: 1,
  H2: 2,
  H3: 3,
  H4: 4,
  H5: 5,
  H6: 6
}
const MARKDOWN_SELECTOR = '.native-chat-markdown'
/** Shown with the messages but not part of them: "Worked for 7s", the made-up footnotes title. */
const CHROME_SELECTOR = '[data-native-chat-turn-status], section[data-footnotes] > h2'

/** The part of `sourceRange` inside `root` as Markdown blocks; null when it holds no chat Markdown. */
export function nativeChatRangeMarkdown(sourceRange: Range, root: Element): FlowContent[] | null {
  const range = visibleRange(sourceRange, root)
  if (!range) {
    return null
  }
  const common = elementOf(range.commonAncestorContainer)
  // Before the hidden check: KaTeX marks the half of a formula that shows as aria-hidden.
  const formula = common?.closest('[data-math-source]')
  if (formula && root.contains(formula)) {
    return toFlow([{ type: 'inlineMath', value: formula.getAttribute('data-math-source') ?? '' }])
  }
  // From the block for a diagram, whose labels are selectable though its svg is not prose.
  const visible = common?.closest('[data-mermaid-source]') ?? common
  if (!common || visible?.closest(HIDDEN_SELECTOR)) {
    return null
  }
  if (
    !common.closest(MARKDOWN_SELECTOR) &&
    ![...common.querySelectorAll(MARKDOWN_SELECTOR)].some((node) => range.intersectsNode(node))
  ) {
    return null
  }
  const walk = { range, caches: createStyleCaches() }
  const scope = selectionScope(common, root, walk)
  // Part of one block is a phrase: it keeps its inline marks but not the block's own marker.
  const nodes = scope.whole
    ? convertNode(scope.element, walk)
    : convertChildren(scope.element, walk)
  const blocks = toFlow(nodes)
  return blocks.length ? blocks : null
}

function convertChildren(parent: Node, walk: Walk): Nodes[] {
  return selectedChildren(parent, walk).flatMap((child) => convertNode(child, walk))
}

function convertNode(node: Node, walk: Walk): Nodes[] {
  if (node instanceof Text) {
    return convertText(node, walk)
  }
  if (!(node instanceof Element)) {
    return []
  }
  // First, so nothing below recovers the source of what a closed disclosure hides.
  if (isOwnSubtreeHidden(node, walk.caches)) {
    return []
  }
  const imageSource = node.getAttribute(IMAGE_SOURCE_ATTRIBUTE)
  if (imageSource !== null) {
    return imageNodes(imageSource, node.getAttribute('data-markdown-image-alt') ?? '')
  }
  if (node.tagName === 'BUTTON' && !node.matches('[data-native-chat-secret]')) {
    // An image that opens a larger view is drawn inside its button.
    return [...node.querySelectorAll('img')].flatMap(convertImage)
  }
  if (node.matches(HIDDEN_SELECTOR) || node.matches(CHROME_SELECTOR)) {
    return []
  }
  const math = node.getAttribute('data-math-source')
  if (math !== null) {
    return formulaHasVisibleOverlap(walk.range, node) ? [{ type: 'inlineMath', value: math }] : []
  }
  const mermaid = node.getAttribute('data-mermaid-source')
  if (mermaid !== null) {
    return [{ type: 'code', lang: 'mermaid', value: mermaid }]
  }
  if (node.matches(CODE_BLOCK_SELECTOR)) {
    return convertCodeBlock(node, walk)
  }
  const imageLink = node.getAttribute('data-native-chat-link-href')
  if (imageLink !== null) {
    return linkNodes(imageLink, toPhrasing(convertChildren(node, walk)))
  }
  const callout = node.getAttribute('data-callout')
  if (callout) {
    return convertCallout(node, callout, walk)
  }
  return convertElement(node, walk)
}

function convertText(node: Text, walk: Walk): PhrasingContent[] {
  const value = selectedText(node, walk)
  const parent = node.parentElement
  // Text beside the prose (a tool row) can show its newlines; prose collapses them to spaces.
  const lines =
    parent && elementPreservesNewlines(parent, walk.caches) ? value.split(/\r?\n/) : [value]
  return lines.flatMap((line, index): PhrasingContent[] => [
    ...(index > 0 ? [{ type: 'break' as const }] : []),
    ...(line ? [{ type: 'text' as const, value: line.replace(/[\t\n\f\r ]+/g, ' ') }] : [])
  ])
}

function convertElement(node: Element, walk: Walk): Nodes[] {
  switch (node.tagName) {
    case 'BR':
      return [{ type: 'break' }]
    case 'HR':
      return [{ type: 'thematicBreak' }]
    case 'IMG':
      return convertImage(node)
    case 'CODE': {
      const value = rawText(node, walk)
      return value ? [{ type: 'inlineCode', value }] : []
    }
    case 'STRONG':
    case 'B':
      return markNodes('strong', toPhrasing(convertChildren(node, walk)))
    case 'EM':
    case 'I':
      return markNodes('emphasis', toPhrasing(convertChildren(node, walk)))
    case 'DEL':
    case 'S':
      return markNodes('delete', toPhrasing(convertChildren(node, walk)))
    case 'A':
      return linkNodes(node.getAttribute('href'), toPhrasing(convertChildren(node, walk)))
    case 'H1':
    case 'H2':
    case 'H3':
    case 'H4':
    case 'H5':
    case 'H6': {
      const children = trimLines(toPhrasing(convertChildren(node, walk)))
      const depth = HEADING_DEPTHS[node.tagName]
      return children.length ? [{ type: 'heading', depth, children }] : []
    }
    case 'BLOCKQUOTE': {
      const children = toFlow(convertChildren(node, walk))
      return children.length ? [{ type: 'blockquote', children }] : []
    }
    case 'UL':
    case 'OL':
      return node.parentElement?.matches('section[data-footnotes]')
        ? convertFootnotes(node, walk)
        : convertList(node, walk)
    case 'TABLE':
      return convertTable(node, walk)
  }
  const children = convertChildren(node, walk)
  return LINE_BLOCK_TAGS.has(node.tagName) ? toFlow(children) : children
}

function convertImage(image: Element): Nodes[] {
  // Avatars and icons around the prose are not part of what was said.
  if (!image.closest(MARKDOWN_SELECTOR)) {
    return []
  }
  const url = image.getAttribute('src') ?? ''
  const alt = image.getAttribute('alt') ?? ''
  // A local image is drawn from a blob or data URL that means nothing outside the app.
  if (/^https?:/i.test(url)) {
    return [{ type: 'image', url, alt }]
  }
  return alt ? [{ type: 'text', value: alt }] : []
}

function convertCodeBlock(node: Element, walk: Walk): Nodes[] {
  const content = node.matches('pre') ? node : node.querySelector('pre')
  if (!content || !walk.range.intersectsNode(content)) {
    return []
  }
  // An open HTML preview hides the source it was drawn from.
  const source = content.hasAttribute('hidden') ? content.textContent : rawText(content, walk)
  const value = source.replace(/\n$/, '')
  // Find shows a matching diagram's source under the diagram, which already gave that source.
  const diagram = node.previousElementSibling
  if (
    diagram?.getAttribute('data-mermaid-source') === value.trimEnd() &&
    walk.range.intersectsNode(diagram)
  ) {
    return []
  }
  return value ? [{ type: 'code', lang: content.getAttribute('data-fence-language'), value }] : []
}

function convertCallout(node: Element, kind: string, walk: Walk): Nodes[] {
  // The first child is the callout's translated title.
  const body = selectedChildren(node, walk).filter((child) => child !== node.firstElementChild)
  const children = toFlow(body.flatMap((child) => convertNode(child, walk)))
  if (!children.length) {
    return []
  }
  const marker: PhrasingContent = { type: 'inlineMath', value: `[!${kind.toUpperCase()}]` }
  const first = children[0]
  const opening: Paragraph =
    first?.type === 'paragraph'
      ? { type: 'paragraph', children: [marker, { type: 'break' }, ...first.children] }
      : { type: 'paragraph', children: [marker] }
  const rest = first?.type === 'paragraph' ? children.slice(1) : children
  return [{ type: 'blockquote', children: [opening, ...rest] }]
}

function convertList(list: Element, walk: Walk): Nodes[] {
  const selected = new Set(selectedChildren(list, walk))
  const items: ListItem[] = []
  let number = Number(list.getAttribute('start') ?? 1) - 1
  let start: number | null = null
  for (const item of list.children) {
    number = item.hasAttribute('value') ? Number(item.getAttribute('value')) : number + 1
    const children = selected.has(item) ? toFlow(convertChildren(item, walk)) : []
    if (!children.length) {
      continue
    }
    start ??= number
    const checkbox = item.querySelector<HTMLInputElement>(
      ':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]'
    )
    items.push({
      type: 'listItem',
      spread: item.querySelector(':scope > p') !== null,
      checked: checkbox ? checkbox.checked : null,
      data: { number },
      children
    })
  }
  const ordered = list.tagName === 'OL'
  return items.length
    ? [
        {
          type: 'list',
          ordered,
          start: ordered ? start : null,
          spread: items.some((item) => item.spread),
          children: items
        }
      ]
    : []
}

function convertFootnotes(list: Element, walk: Walk): Nodes[] {
  return selectedChildren(list, walk).flatMap((item): Nodes[] => {
    const back = item instanceof Element && item.querySelector(FOOTNOTE_BACK_SELECTOR)
    const identifier = back && footnoteIdentifier(back.getAttribute('href'))
    const children = toFlow(convertChildren(item, walk))
    return identifier && children.length
      ? [{ type: 'footnoteDefinition', identifier, children }]
      : children
  })
}

function convertTable(table: Element, walk: Walk): Nodes[] {
  const rows = [...table.querySelectorAll('tr')].filter(
    (row) => row.closest('table') === table && walk.range.intersectsNode(row)
  )
  const children = rows
    // Cells outside the selection stay as empty ones, so the rest keep their columns.
    .map((row) =>
      [...row.children].map((cell) => ({
        type: 'tableCell' as const,
        children: walk.range.intersectsNode(cell)
          ? trimLines(toPhrasing(convertChildren(cell, walk)))
          : []
      }))
    )
    .filter((cells) => cells.some((cell) => cell.children.length))
    .map((cells): Table['children'][number] => ({ type: 'tableRow', children: cells }))
  const align = [...(rows[0]?.children ?? [])].map((cell): AlignType => {
    const value = cell instanceof HTMLElement ? cell.style.textAlign : ''
    return value === 'left' || value === 'right' || value === 'center' ? value : null
  })
  return children.length ? [{ type: 'table', align, children }] : []
}

function elementOf(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement
}
