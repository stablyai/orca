import { nativeChatVisualRemarkPlugins } from '../media/visuals/native-chat-visual-markdown-syntax'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import type { Root, RootContent } from 'hast'
import {
  commentMarkdownSanitizeSchema,
  commentMarkdownAllowedTagNames
} from '../../../../../shared/markdown/comment-markdown-sanitize-schema'
import { commentMarkdownUrlTransform } from '../../comment-markdown/comment-markdown-sanitize'
import { remarkUnknownHtmlAsText } from '../../../../../shared/markdown/comment-markdown-unknown-html-as-text'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { commentMarkdownRemarkPlugins } from '../../../../../shared/markdown/comment-markdown-remark-plugins'
import { remarkChatMath } from '../../../../../shared/markdown/chat-markdown-math'
import { remarkSpacedFileDestinations } from '../../../../../shared/markdown/remark-spaced-file-destinations'
import { remarkWindowsPaths } from '../../../../../shared/markdown/remark-windows-paths'
import { remarkNativeChatFileDestinations } from './native-chat-markdown-file-destinations'

const EMPTY_SOURCES: readonly string[] = Object.freeze([])

function sourceReader(mode: 'images' | 'visuals' | 'shared-files') {
  const parser = unified()
    .use(remarkParse)
    .use(remarkUnknownHtmlAsText(commentMarkdownAllowedTagNames))
    .use(commentMarkdownRemarkPlugins)
    .use(remarkSpacedFileDestinations)
    .use(remarkWindowsPaths)
    .use(remarkChatMath)
    .use(mode === 'visuals' ? nativeChatVisualRemarkPlugins('image-source-discovery') : [])
    .use(remarkNativeChatFileDestinations)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(rehypeSanitize, commentMarkdownSanitizeSchema)
  const sources = new WeakMap<NativeChatMessage['blocks'], readonly string[]>()

  return function readSources(message: Pick<NativeChatMessage, 'blocks'>): readonly string[] {
    const cached = sources.get(message.blocks)
    if (cached) {
      return cached
    }
    const { markdown } = deriveNativeChatRowContent(message.blocks)
    // Authored links to local image files can produce previews too, including reference links and autolinks.
    if (!markdown.includes('[') && !markdown.includes('<')) {
      sources.set(message.blocks, EMPTY_SOURCES)
      return EMPTY_SOURCES
    }
    const root = parser.runSync(parser.parse(markdown))
    const urls: string[] = []
    function collect(node: Root | RootContent): void {
      if (node.type === 'element') {
        // Quoted links belong to the original author, not the bot answering them.
        if (mode === 'shared-files' && node.tagName === 'blockquote') {
          return
        }
        const key =
          node.tagName === 'img'
            ? 'src'
            : mode === 'shared-files' && node.tagName === 'a'
              ? 'href'
              : null
        const value = key && node.properties[key]
        if (key && typeof value === 'string') {
          const source = commentMarkdownUrlTransform(value, key, node)
          if (source) {
            urls.push(source)
          }
        }
      }
      if ('children' in node) {
        for (const child of node.children) {
          collect(child)
        }
      }
    }
    collect(root)
    const result = urls.length === 0 ? EMPTY_SOURCES : urls
    sources.set(message.blocks, result)
    return result
  }
}

export const nativeChatMarkdownImageSources = sourceReader('images')
export const nativeChatVisualMarkdownImageSources = sourceReader('visuals')
export const nativeChatMarkdownSharedFileSources = sourceReader('shared-files')
