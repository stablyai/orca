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
import { remarkNativeChatFileDestinations } from './native-chat-markdown-file-destinations'

const EMPTY_SOURCES: readonly string[] = Object.freeze([])
const HTML_IMG_TAG_RE = /<img\b/i

function sourceReader(visuals: boolean) {
  let parser: ReturnType<typeof createParser> | null = null
  const createParser = () =>
    unified()
      .use(remarkParse)
      .use(remarkUnknownHtmlAsText(commentMarkdownAllowedTagNames))
      .use(commentMarkdownRemarkPlugins)
      .use(remarkChatMath)
      .use(visuals ? nativeChatVisualRemarkPlugins('image-source-discovery') : [])
      .use(remarkNativeChatFileDestinations)
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(rehypeRaw)
      .use(rehypeSanitize, commentMarkdownSanitizeSchema)
  const sources = new WeakMap<NativeChatMessage['blocks'], readonly string[]>()

  return function imageSources(message: NativeChatMessage): readonly string[] {
    const cached = sources.get(message.blocks)
    if (cached) {
      return cached
    }
    const { markdown } = deriveNativeChatRowContent(message.blocks)
    // Skip full remark+rehype+sanitize AST construction on every streaming chunk when no image syntax is present.
    if (!markdown.includes('![') && !HTML_IMG_TAG_RE.test(markdown)) {
      sources.set(message.blocks, EMPTY_SOURCES)
      return EMPTY_SOURCES
    }
    const activeParser = (parser ??= createParser())
    const root = activeParser.runSync(activeParser.parse(markdown))
    const images: string[] = []
    function collect(node: Root | RootContent): void {
      if (
        node.type === 'element' &&
        node.tagName === 'img' &&
        typeof node.properties.src === 'string'
      ) {
        const source = commentMarkdownUrlTransform(node.properties.src, 'src', node)
        if (source) {
          images.push(source)
        }
      }
      if ('children' in node) {
        for (const child of node.children) {
          collect(child)
        }
      }
    }
    collect(root)
    const result = images.length === 0 ? EMPTY_SOURCES : images
    sources.set(message.blocks, result)
    return result
  }
}

export const nativeChatMarkdownImageSources = sourceReader(false)
export const nativeChatVisualMarkdownImageSources = sourceReader(true)
