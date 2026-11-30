import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import type { Element, Root, RootContent } from 'hast'
import type { Components, Options as MarkdownOptions } from 'react-markdown'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import type { SlackPeople } from '../../../../shared/connectors/slack-message-markup'
import type { FileLinkExists } from '../../../../shared/native-chat/file-access/native-chat-file-link-tree'
import type { CommentMarkdownExtension } from './CommentMarkdown'

type RemarkPlugins = NonNullable<MarkdownOptions['remarkPlugins']>
type RehypePlugins = NonNullable<MarkdownOptions['rehypePlugins']>
type UrlTransform = NonNullable<MarkdownOptions['urlTransform']>
type MarkdownOptionKeyTarget = CommentMarkdownExtension | FileLinkExists | SlackPeople

const MAX_CACHED_HAST_ENTRIES = 256
const MAX_CACHED_HAST_BYTES = 1024 * 1024
export const MAX_CACHED_HAST_SOURCE_LENGTH = 32_768

const URL_PROPERTIES = ['href', 'src', 'cite', 'action', 'formAction'] as const

const parsedHastCache = new BoundedMap<string, Root>({
  maxEntries: MAX_CACHED_HAST_ENTRIES,
  maxBytes: MAX_CACHED_HAST_BYTES,
  sizeOf: (_tree, key) => key.length * 10 + 512
})

const stableObjectIds = new WeakMap<MarkdownOptionKeyTarget, number>()
let nextStableObjectId = 1

export function stableMarkdownOptionId(value: MarkdownOptionKeyTarget | undefined): number {
  if (!value) {
    return 0
  }
  let id = stableObjectIds.get(value)
  if (id === undefined) {
    id = nextStableObjectId++
    stableObjectIds.set(value, id)
  }
  return id
}

function applyUrlTransform(node: Root | RootContent, urlTransform: UrlTransform): void {
  if (node.type === 'element') {
    const element: Element = node
    for (const prop of URL_PROPERTIES) {
      const value = element.properties[prop]
      if (typeof value === 'string') {
        const transformed = urlTransform(value, prop, element)
        element.properties[prop] = transformed ?? undefined
      }
    }
  }
  if ('children' in node) {
    for (const child of node.children) {
      applyUrlTransform(child, urlTransform)
    }
  }
}

/**
 * Renders settled markdown through a bounded HAST cache so reopening recent chats skips
 * remarkParse, remark-gfm, remark-rehype, rehype-raw, and rehype-sanitize on every row.
 */
export function renderCachedCommentMarkdown({
  cacheKey,
  source,
  remarkPlugins,
  rehypePlugins,
  components,
  urlTransform
}: {
  cacheKey: string
  source: string
  remarkPlugins: RemarkPlugins
  rehypePlugins: RehypePlugins
  components: Components | null | undefined
  urlTransform: UrlTransform | null | undefined
}): React.ReactNode {
  let hast = parsedHastCache.get(cacheKey)
  if (!hast) {
    const processor = unified()
      .use(remarkParse)
      .use(remarkPlugins)
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(rehypePlugins)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remark-rehype produces a hast Root.
    hast = processor.runSync(processor.parse(source), source) as Root
    if (urlTransform) {
      applyUrlTransform(hast, urlTransform)
    }
    parsedHastCache.set(cacheKey, hast)
  }
  return toJsxRuntime(hast, {
    Fragment,
    jsx,
    jsxs,
    components: components ?? undefined,
    passNode: true,
    ignoreInvalidStyle: true,
    elementAttributeNameCase: 'react',
    stylePropertyNameCase: 'dom'
  })
}
