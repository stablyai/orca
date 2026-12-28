import type { RootContent } from 'mdast'
import type { ReactNode } from 'react'
import type { MarkdownBlockContext, ParagraphText } from './mobile-markdown-blocks'

type DrawnBlock = {
  ctx: MarkdownBlockContext
  text: ParagraphText
  element: ReactNode
}

/** Top-level blocks drawn while the text grows. A finished block keeps its node across parses,
 *  so it keeps its element too, and React skips its subtree. */
const drawnBlocks = new WeakMap<RootContent, DrawnBlock>()

function isStyleObject(style: unknown): style is Record<string, unknown> {
  return typeof style === 'object' && style !== null && !Array.isArray(style)
}

/** Callers build their style arrays on every render, so styles compare by value. */
function sameStyle(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((style, index) => sameStyle(style, b[index]))
  }
  if (!isStyleObject(a) || !isStyleObject(b)) {
    return false
  }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

/** `mermaidOccurrences` is left out: diagrams draw only once the text stops growing. So is `fade`:
 *  a finished block's words have been drawn, so its element, spans and all, stands. */
function sameContext(a: MarkdownBlockContext, b: MarkdownBlockContext): boolean {
  return (
    a.growing === b.growing &&
    a.chatMath === b.chatMath &&
    a.textScale === b.textScale &&
    a.lineSpacing === b.lineSpacing &&
    a.fontFamily === b.fontFamily &&
    a.tone === b.tone &&
    a.styles === b.styles &&
    a.colors === b.colors &&
    a.t === b.t &&
    a.onOpenFile === b.onOpenFile &&
    a.onOpenItem === b.onOpenItem &&
    a.onOpenLink === b.onOpenLink &&
    a.onOpenAnchor === b.onOpenAnchor &&
    a.headingRef === b.headingRef &&
    a.filePathsLinkedInTree === b.filePathsLinkedInTree &&
    a.detectedFileExists === b.detectedFileExists &&
    a.rowLongPress === b.rowLongPress &&
    a.renderImage === b.renderImage &&
    a.documentImages === b.documentImages &&
    a.renderVisual === b.renderVisual &&
    sameStyle(a.listText, b.listText) &&
    sameStyle(a.listMarker, b.listMarker) &&
    a.listLevel === b.listLevel &&
    a.directives.length === b.directives.length &&
    a.directives.every(
      (directive, index) =>
        directive.file === b.directives[index]?.file &&
        directive.title === b.directives[index]?.title
    ) &&
    a.cards.length === b.cards.length &&
    a.cards.every((card, index) => JSON.stringify(card) === JSON.stringify(b.cards[index]))
  )
}

/** While the text grows, the block's element from the last render when nothing it draws with
 *  changed; otherwise `render()`. Once the text stops, its drawings are let go. */
export function drawnBlock(
  node: RootContent,
  ctx: MarkdownBlockContext,
  text: ParagraphText,
  render: () => ReactNode
): ReactNode {
  if (!ctx.growing) {
    drawnBlocks.delete(node)
    return render()
  }
  const drawn = drawnBlocks.get(node)
  if (
    drawn?.text.selectable === text.selectable &&
    sameStyle(drawn.text.style, text.style) &&
    sameContext(drawn.ctx, ctx)
  ) {
    return drawn.element
  }
  const element = render()
  drawnBlocks.set(node, { ctx, text, element })
  return element
}
