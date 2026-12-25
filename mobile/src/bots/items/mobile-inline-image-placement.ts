// The attachment paths mobile Markdown actually draws through its image renderer. Only direct
// paragraph and table-cell images (including ones nested in blockquotes, lists and tables) become
// tiles; images inside emphasis, headings, links or HTML stay inline text, so those attachments must
// keep their entry in the bottom strip.
import type { BotItemCommentImage } from '../../../../src/shared/bots/bot-items'
import { matchBotItemCommentImage } from '../../../../src/shared/bots/bot-item-inline-images'
import { mobileMarkdownImageSources } from '../../components/markdown/blocks/mobile-markdown-image-placement'
import { parseMobileMarkdownTree } from '../../components/markdown/parsing/mobile-markdown-tree'

export function mobileRenderedInlineImagePaths(
  text: string,
  images: readonly BotItemCommentImage[]
): Set<string> {
  if (!text.includes('![')) {
    return new Set()
  }
  const root = parseMobileMarkdownTree(text, false, true)
  const paths = new Set<string>()
  for (const href of mobileMarkdownImageSources(root, () => true)) {
    const matched = matchBotItemCommentImage(href, images)
    if (matched) {
      paths.add(matched.path)
    }
  }
  return paths
}
