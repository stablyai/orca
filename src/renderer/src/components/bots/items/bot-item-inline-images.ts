import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import type { BotItemCommentImage } from '#shared/bots/bot-items'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { chatMarkdownRemarkPlugins } from '#shared/markdown/chat-markdown-pipeline'

const parser = unified().use(remarkParse).use(chatMarkdownRemarkPlugins)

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
    const tree = parser.parse(text)
    const definitions = new Map<string, string>()
    visit(tree, 'definition', ({ identifier, url }) => {
      if (!definitions.has(identifier)) {
        definitions.set(identifier, url)
      }
    })
    visit(tree, ['image', 'imageReference'] as const, (node) => {
      const url = node.type === 'image' ? node.url : definitions.get(node.identifier)
      const name = attachmentFilename(url)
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
