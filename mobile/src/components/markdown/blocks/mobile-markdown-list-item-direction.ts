import type { Image, List, Nodes, RootContent } from 'mdast'
import { Platform, type TextStyle } from 'react-native'
import {
  DIRECTION_SAMPLE_CHARS,
  firstStrongTextDirection,
  type TextDirection
} from '../../../../../src/shared/text/first-strong-text-direction'
import { inlineLabel, plainText } from '../parsing/mobile-markdown-plain-text'
import {
  mobileMarkdownBlockIsLiteral,
  mobileMarkdownParagraphImages
} from './mobile-markdown-image-placement'
import type { MarkdownBlockContext } from './mobile-markdown-blocks'

type Scan = { budget: number; pictures: ReadonlySet<Image> }

/** The text a leaf draws, as renderPhrasing draws it; undefined for nodes drawn from their children. */
function drawnText(node: Nodes, pictures: ReadonlySet<Image>): string | undefined {
  switch (node.type) {
    case 'image':
      return pictures.has(node) ? '' : inlineLabel(node)
    case 'footnoteReference':
    case 'link':
    case 'linkReference':
    case 'imageReference':
      return inlineLabel(node)
    case 'inlineMath':
      // Shown until KaTeX loads, and when it can't parse the formula.
      return node.source
    default:
      return 'value' in node ? node.value : undefined
  }
}

/** The direction `dir="auto"` reads from these nodes' text: by the first letter, within one budget. */
function firstStrongDirection(nodes: readonly Nodes[], scan: Scan): TextDirection | undefined {
  for (const node of nodes) {
    if (
      node.type === 'code' ||
      node.type === 'table' ||
      (node.type === 'blockquote' && node.data?.callout)
    ) {
      // Drawn left-aligned whatever their text (a callout opens with its fixed title row), so the
      // marker stays beside them.
      return 'ltr'
    }
    const text = drawnText(node, scan.pictures)
    let direction: TextDirection | undefined
    if (text !== undefined) {
      const sample = text.slice(0, scan.budget)
      scan.budget -= sample.length
      direction = firstStrongTextDirection(sample)
    } else if (node.type === 'details') {
      // Its first line is the summary, drawn apart from (and often over a closed) body.
      direction = firstStrongDirection(node.summary, scan)
    } else if ('children' in node) {
      direction = firstStrongDirection(node.children, scan)
    }
    if (direction || scan.budget <= 0) {
      return direction
    }
  }
  return undefined
}

// Why: react-native-web gives each root Text dir="auto", so an RTL item's text sits on the right.
// Native rows keep their order.
export function listItemReadsRtl(
  body: { nodes: readonly RootContent[]; depth: number },
  renderImage: MarkdownBlockContext['renderImage']
): boolean {
  const first = body.nodes[0]
  if (Platform.OS !== 'web' || first === undefined) {
    return false
  }
  if (mobileMarkdownBlockIsLiteral(first, body.depth)) {
    return firstStrongTextDirection(plainText(first).slice(0, DIRECTION_SAMPLE_CHARS)) === 'rtl'
  }
  // Same test as renderImageParagraph: only images it draws as pictures leave no text behind.
  const pictures = new Set(
    mobileMarkdownParagraphImages(first, body.depth).filter(
      (image) => renderImage?.(image.url, image.alt ?? '', image.data?.width) != null
    )
  )
  return firstStrongDirection([first], { budget: DIRECTION_SAMPLE_CHARS, pictures }) === 'rtl'
}

/** How many digits a list's widest number has. Chat keeps numbers as typed, so it may sit anywhere;
 *  read once per list, not per item. */
export function listNumberDigits(node: List): number {
  const start = node.start ?? 1
  return node.children.reduce(
    (widest, item, index) => Math.max(widest, String(item.data?.value ?? start + index).length),
    1
  )
}

/** Numbers end on the edge beside the text, in a column as wide as the longest, so every item's text starts together. */
export function listNumberColumn(digits: number, fontSize: number, rtl: boolean): TextStyle {
  return {
    minWidth: (digits + 1) * 0.6 * fontSize,
    textAlign: rtl ? 'left' : 'right',
    writingDirection: rtl ? 'rtl' : undefined,
    fontVariant: ['tabular-nums']
  }
}
