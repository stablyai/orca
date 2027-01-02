import type { Blockquote, Root, RootContent } from 'mdast'
import { visit } from 'unist-util-visit'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'

const TITLE_MARKER = /^\+\+\+[ \t]+/

/** Linear stores the title and the closing `+++` as paragraphs of their own. */
function sectionMarker(node: RootContent): 'open' | 'close' | null {
  if (node.type !== 'paragraph' || node.children[0]?.type !== 'text') {
    return null
  }
  const [{ value }] = node.children
  if (node.children.length === 1 && value === '+++') {
    return 'close'
  }
  const isOneLine = node.position?.start.line === node.position?.end.line
  return isOneLine && TITLE_MARKER.test(value) ? 'open' : null
}

function foldSection([title, ...body]: RootContent[]): Blockquote {
  if (title.type === 'paragraph' && title.children[0]?.type === 'text') {
    title.children[0].value = title.children[0].value.replace(TITLE_MARKER, '')
    title.data = { ...title.data, hName: 'summary' }
  }
  const section: Blockquote = { type: 'blockquote', data: { hName: 'details' }, children: [] }
  const children: RootContent[] = section.children
  children.push(title, ...body)
  return section
}

function foldSections(children: RootContent[]): void {
  const openTitles: number[] = []
  for (let index = 0; index < children.length; index += 1) {
    const marker = sectionMarker(children[index])
    if (marker === 'open') {
      openTitles.push(index)
    }
    const start = marker === 'close' ? openTitles.pop() : undefined
    if (start !== undefined) {
      children.splice(start, index - start + 1, foldSection(children.slice(start, index)))
      index = start
    }
  }
}

export function remarkLinearCollapsibleSections(): (tree: Root) => void {
  return (tree) =>
    visit(tree, ['root', 'blockquote', 'listItem'], (node) => {
      if ('children' in node) {
        foldSections(node.children)
      }
    })
}

/** Markdown for Linear comments. */
export const linearCommentMarkdown: CommentMarkdownExtension = {
  remarkPlugins: [remarkLinearCollapsibleSections],
  sanitizeAttributes: {},
  components: {}
}
