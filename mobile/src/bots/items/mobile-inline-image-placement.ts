// The attachment paths mobile Markdown actually draws through its image renderer. Direct paragraph
// and table-cell images (including ones nested in blockquotes, lists, details, tables and
// footnotes) and slides inside closed `carousel` fences become tiles; images inside emphasis,
// headings, links or HTML stay inline text, so those attachments must keep their entry in the
// bottom strip.
import type { RootContent } from 'mdast'
import type { BotItemCommentImage } from '#shared/bots/items/bot-items'
import { quoteClaudeInsights } from '#shared/markdown/claude-insight-quotes'
import {
  isMarkdownCarouselLanguage,
  parseMarkdownImageCarousel
} from '#shared/markdown/markdown-carousel'
import { matchBotItemCommentImage } from '#shared/bots/bot-item-inline-image-match'
import {
  parseBotItemImageMarkerDestination,
  prepareBotItemCommentText
} from '#shared/bots/bot-item-inline-image-markers'
import { codeFenceClosed } from '../../components/markdown/blocks/mobile-markdown-code-nodes'
import {
  mobileMarkdownNestedBlocks,
  mobileMarkdownParagraphImages
} from '../../components/markdown/blocks/mobile-markdown-image-placement'
import { parseMobileMarkdownTree } from '../../components/markdown/parsing/mobile-markdown-tree'

function collectMobileRenderedImageSources(
  nodes: readonly RootContent[],
  depth: number,
  out: string[]
): void {
  for (const node of nodes) {
    for (const image of mobileMarkdownParagraphImages(node, depth)) {
      out.push(image.url)
    }
    if (
      node.type === 'code' &&
      codeFenceClosed(node) &&
      isMarkdownCarouselLanguage(node.lang ?? undefined)
    ) {
      const slides = parseMarkdownImageCarousel(node.value)
      if (slides) {
        for (const slide of slides) {
          out.push(slide.src)
        }
      }
    }
    for (const nested of mobileMarkdownNestedBlocks(node, depth)) {
      collectMobileRenderedImageSources(nested.nodes, nested.depth, out)
    }
  }
}

export function mobileRenderedInlineImagePaths(
  text: string,
  images: readonly BotItemCommentImage[]
): Set<string> {
  // `[Image #N]` markers become indexed image destinations before the Markdown parse.
  const prepared = prepareBotItemCommentText(text, images)
  // The renderer quotes Claude insights before trimming, so mirror that order: an indented line
  // after an insight heading becomes a code block, while leading indentation at the document start
  // is trimmed away and does draw inline.
  const renderedText = quoteClaudeInsights(prepared.text, false).trim()
  if (!renderedText.includes('![')) {
    return new Set()
  }
  const root = parseMobileMarkdownTree(renderedText, false, true)
  const sources: string[] = []
  collectMobileRenderedImageSources(root.children, 0, sources)
  const paths = new Set<string>()
  for (const href of sources) {
    const markerNumber = parseBotItemImageMarkerDestination(href)
    if (markerNumber !== null) {
      const markerImage = images[markerNumber - 1]
      if (markerImage) {
        paths.add(markerImage.path)
      }
      continue
    }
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
