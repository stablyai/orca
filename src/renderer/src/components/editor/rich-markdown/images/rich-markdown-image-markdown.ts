import type { JSONContent } from '@tiptap/core'
import { formatMarkdownDestination } from '../links/rich-markdown-link-destination'

export function renderImageMarkdown(node: JSONContent): string {
  const alt = node.attrs?.alt ?? ''
  const title = node.attrs?.title ?? ''
  const src = formatMarkdownDestination(node.attrs?.src ?? '')
  return title ? `![${alt}](${src} "${title}")` : `![${alt}](${src})`
}
