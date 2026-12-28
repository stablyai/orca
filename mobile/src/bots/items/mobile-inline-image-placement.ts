// The attachment paths mobile Markdown actually draws through its image renderer. Only direct
// paragraph and table-cell images (including ones nested in blockquotes, lists and tables) become
// tiles; images inside emphasis, headings, links or HTML stay inline text, so those attachments must
// keep their entry in the bottom strip.
import type { BotItemCommentImage } from '../../../../src/shared/bots/items/bot-items'
import { quoteClaudeInsights } from '../../../../src/shared/markdown/claude-insight-quotes'
import { matchBotItemCommentImage } from '../../../../src/shared/bots/bot-item-inline-image-match'
import { mobileMarkdownImageSources } from '../../components/markdown/blocks/mobile-markdown-image-placement'
import { parseMobileMarkdownTree } from '../../components/markdown/parsing/mobile-markdown-tree'

export function mobileRenderedInlineImagePaths(
  text: string,
  images: readonly BotItemCommentImage[]
): Set<string> {
  if (!text.includes('![')) {
    return new Set()
  }
  // The renderer quotes Claude insights before trimming, so mirror that order: an indented line
  // after an insight heading becomes a code block, while leading indentation at the document start
  // is trimmed away and does draw inline.
  const renderedText = quoteClaudeInsights(text, false).trim()
  if (!renderedText.includes('![')) {
    return new Set()
  }
  const root = parseMobileMarkdownTree(renderedText, false, true)
  const paths = new Set<string>()
  for (const href of mobileMarkdownImageSources(root, () => true)) {
    const matched = matchBotItemCommentImage(href, images)
    if (matched) {
      paths.add(matched.path)
    }
  }
  return paths
}

/**
 * Lightbox order matching the comment's visual layout: attachments the renderer draws inline in
 * source order first, then every remaining attachment (the bottom strip) in its original order.
 */
export function mobileInlineImageGalleryImages<T extends { path: string }>(
  images: readonly T[],
  renderedPaths: ReadonlySet<string>
): T[] {
  const byPath = new Map(images.map((image) => [image.path, image]))
  const inlineOrdered = [...renderedPaths].flatMap((path) => {
    const image = byPath.get(path)
    return image ? [image] : []
  })
  return [...inlineOrdered, ...images.filter((image) => !renderedPaths.has(image.path))]
}
