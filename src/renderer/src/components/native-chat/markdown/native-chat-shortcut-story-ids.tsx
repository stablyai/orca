import type { ComponentPropsWithoutRef, ElementType } from 'react'
import type { ExtraProps } from 'react-markdown'
import { ShortcutIcon } from '@/components/icons/ShortcutIcon'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { useShortcutConnected } from '@/lib/shortcut/shortcut-connection-store'
import { LinkPeekCard } from '../links/previews/NativeChatLinkPeek'
import { NativeChatShortcutPeekBody } from '../links/previews/NativeChatShortcutLinkPeek'
import { splitShortcutStoryIds } from '../../../../../shared/shortcut/shortcut-story-reference'

// Hast property sanitize must let through to the span renderer.
const STORY_PROPERTY = 'dataOrcaShortcutStory'
const SKIPPED = new Set([
  'code',
  'inlineCode',
  'link',
  'linkReference',
  'html',
  'math',
  'inlineMath'
])

export type MarkdownNode = {
  type: string
  value?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

const RAW_OPEN = /^<(a|code)\b[^>]*[^/>]>$|^<(a|code)>$/i
const RAW_CLOSE = /^<\/(a|code)\s*>$/i

/** Inline raw HTML arrives as html, text, html siblings, so text between `<a>` or `<code>` and its close is skipped here. */
export function linkifyStoryIds(node: MarkdownNode): void {
  if (SKIPPED.has(node.type) || !node.children) {
    return
  }
  let rawDepth = 0
  node.children = node.children.flatMap((child): MarkdownNode[] => {
    if (child.type === 'html' && child.value !== undefined) {
      if (RAW_OPEN.test(child.value.trim())) {
        rawDepth += 1
      } else if (RAW_CLOSE.test(child.value.trim())) {
        rawDepth = Math.max(0, rawDepth - 1)
      }
    }
    if (rawDepth > 0) {
      return [child]
    }
    if (child.type !== 'text' || child.value === undefined || child.data) {
      linkifyStoryIds(child)
      return [child]
    }
    return splitShortcutStoryIds(child.value).map((segment) =>
      segment.storyId
        ? {
            type: 'text',
            value: segment.text,
            data: { hName: 'span', hProperties: { [STORY_PROPERTY]: String(segment.storyId) } }
          }
        : { type: 'text', value: segment.text }
    )
  })
}

type SpanProps = ComponentPropsWithoutRef<'span'> &
  ExtraProps & { 'data-orca-shortcut-story'?: string }

function ShortcutStoryId({
  node: _node,
  'data-orca-shortcut-story': story,
  ...props
}: SpanProps): React.JSX.Element {
  const connected = useShortcutConnected()
  // A bare SC-123 is only a story to someone who uses Shortcut; for anyone else it is just text.
  if (connected !== true || !story) {
    return <span {...props} />
  }
  return (
    <LinkPeekCard
      side="top"
      retryKey={undefined}
      body={
        <NativeChatShortcutPeekBody reference={{ storyId: Number(story), workspaceSlug: null }} />
      }
    >
      <span {...props} tabIndex={0} className="cursor-help whitespace-nowrap">
        <ShortcutIcon className="mr-1 inline-block size-[1em] align-[-0.14em]" />
        <span className="underline decoration-dotted underline-offset-2">{props.children}</span>
      </span>
    </LinkPeekCard>
  )
}

/** Makes bare Shortcut story ids (SC-123, sc-123) in chat prose hoverable once Shortcut is connected. */
export function createNativeChatShortcutStoryIdExtension(
  BaseSpan: ElementType | undefined
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span = (props: SpanProps): React.JSX.Element =>
    'data-orca-shortcut-story' in props ? (
      <ShortcutStoryId {...props} />
    ) : BaseSpan ? (
      <BaseSpan {...props} />
    ) : (
      <span {...props} />
    )
  return {
    remarkPlugins: [() => (tree: MarkdownNode) => linkifyStoryIds(tree)],
    sanitizeAttributes: { span: [STORY_PROPERTY] },
    components: { span: Span }
  }
}
