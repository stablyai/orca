import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import type { BotItemCommentImage } from '#shared/bots/items/bot-items'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { chatMarkdownRemarkPlugins } from '#shared/markdown/chat-markdown-pipeline'

const parser = unified().use(remarkParse).use(chatMarkdownRemarkPlugins)
const toHtml = unified().use(remarkRehype)

function attachmentFilename(src: string | undefined): string | undefined {
  if (!src) {
    return undefined
  }
  try {
    const name = decodeURIComponent(src.replace(/%(?![\da-f]{2})/gi, '%25'))
    // Destinations must be filenames before they can enter the attachment lookup.
    return /[\\/\p{Cc}]/u.test(name) || /^([a-z][a-z\d+.-]*:|\.{1,2}$)/i.test(name)
      ? undefined
      : name
  } catch {
    return undefined
  }
}

export function botItemInlineImages(text: string, images: readonly BotItemCommentImage[]) {
  const referenced = new Map<string, number>()
  if (images.length && text.includes('![')) {
    // Use the renderer's conversion to resolve image references and omit unused footnotes.
    const html = toHtml.runSync(parser.parse(text))
    visit(html, 'element', ({ tagName, properties }) => {
      if (tagName !== 'img' || typeof properties.src !== 'string') {
        return
      }
      const name = attachmentFilename(properties.src)
      if (!name || referenced.has(name)) {
        return
      }
      let index = images.findIndex((image) => image.name === name)
      if (index === -1) {
        index = images.findIndex((image) => getRuntimePathBasename(image.path) === name)
      }
      if (index !== -1) {
        referenced.set(name, index)
      }
    })
  }
  const used = new Set(referenced.values())
  return {
    resolve: (src: string | undefined): number | undefined => {
      const name = attachmentFilename(src)
      return name === undefined ? undefined : referenced.get(name)
    },
    remaining: images.flatMap((_, index) => (used.has(index) ? [] : [index]))
  }
}
