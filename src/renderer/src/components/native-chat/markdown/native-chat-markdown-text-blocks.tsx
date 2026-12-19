import type { Element } from 'hast'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import {
  MarkdownList,
  MarkdownListItem,
  markdownNodeDirection
} from '@/components/comment-markdown/markdown-text-direction'

// A heading gets twice the 10px block gap above it and just the block gap under it, so it reads as
// the start of what follows: blocks with wider margins (tables, code, quotes, headings) take the
// block gap after a heading. Paragraphs and lists keep theirs, so item cards' denser heading
// overrides space as before. Blocks are named because a `+ *` rule costs Blink style invalidation.
const HEADING_SPACING =
  'mt-5 mb-2.5 font-semibold first:mt-0 [&+:is(div,pre,blockquote,hr,h1,h2,h3,h4,h5,h6)]:mt-2.5'

// Agents often title a section with a bold-only line. A top-level one spaces like a heading once a
// block follows it (so a streaming "**Note:**" doesn't jump) and stays tight under a heading or
// another bold line. `:where` keeps its weight low so cards' own paragraph margins still win.
const PARAGRAPH_SPACING = 'my-2.5 first:mt-0 last:mb-0'
const BOLD_LINE_HEADING_SPACING = `${PARAGRAPH_SPACING} [:where(.native-chat-markdown)>&:where(:not(:first-child,:last-child,:is(h1,h2,h3,h4,h5,h6,[data-bold-line])+p))]:mt-5 [:where(.native-chat-markdown)>&+:is(div,pre,blockquote,hr,h1,h2,h3,h4,h5,h6)]:mt-2.5`

function isBoldOnlyParagraph(node: Element | undefined): boolean {
  const content = node?.children.filter(
    (child) => child.type !== 'text' || child.value.trim() !== ''
  )
  return content?.length === 1 && content[0].type === 'element' && content[0].tagName === 'strong'
}

function nativeChatHeading(
  Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6',
  className = HEADING_SPACING
): CommentMarkdownExtension['components']['h1'] {
  return ({ node, children }) => (
    <Tag dir={markdownNodeDirection(node)} className={className}>
      {children}
    </Tag>
  )
}

// The chat's own text blocks: list items take the paragraphs' line height (the shared comment
// renderer gives them leading-relaxed), 10px between blocks and 3px between items at 13px.
export const NATIVE_CHAT_TEXT_BLOCK_COMPONENTS: CommentMarkdownExtension['components'] = {
  h1: nativeChatHeading('h1', `${HEADING_SPACING} leading-tight`),
  h2: nativeChatHeading('h2', `${HEADING_SPACING} leading-tight`),
  h3: nativeChatHeading('h3', `${HEADING_SPACING} leading-tight`),
  h4: nativeChatHeading('h4'),
  h5: nativeChatHeading('h5'),
  h6: nativeChatHeading('h6'),
  p: ({ node, children }) => {
    const boldLine = isBoldOnlyParagraph(node)
    return (
      <p
        dir={markdownNodeDirection(node)}
        className={boldLine ? BOLD_LINE_HEADING_SPACING : PARAGRAPH_SPACING}
        data-bold-line={boldLine ? '' : undefined}
      >
        {children}
      </p>
    )
  },
  ul: ({ node, children }) => (
    <MarkdownList tag="ul" node={node} className="my-2.5 ms-5 list-disc space-y-0.75">
      {children}
    </MarkdownList>
  ),
  ol: ({ node, children, start }) => (
    <MarkdownList
      tag="ol"
      node={node}
      start={start}
      className="my-2.5 ms-5 list-decimal space-y-0.75"
    >
      {children}
    </MarkdownList>
  ),
  li: ({ node, children, value }) => (
    <MarkdownListItem node={node} value={value} className="[&>input]:pointer-events-none">
      {children}
    </MarkdownListItem>
  )
}
