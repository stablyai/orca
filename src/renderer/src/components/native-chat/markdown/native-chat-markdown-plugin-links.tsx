// Text a plugin's `contributes.chatLinks` pattern matches becomes a link its worker answers.
import type { ComponentPropsWithoutRef, ElementType } from 'react'
import type { Root } from 'mdast'
import type { ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import {
  markPluginChatLinks,
  PLUGIN_CHAT_LINK_PROPERTY,
  type PluginChatLinkMatcher
} from '../../../../../shared/plugins/contributions/plugin-chat-link-matcher'
import { NativeChatPluginLink } from '../links/plugin-links/NativeChatPluginLink'

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

function textOf(children: React.ReactNode): string {
  if (typeof children === 'string') {
    return children
  }
  return Array.isArray(children) ? children.map(textOf).join('') : ''
}

/** Adds plugin chat links to a chat's extension, last: text earlier passes drew stays theirs. */
export function withNativeChatPluginLinks(
  base: CommentMarkdownExtension,
  matchers: readonly PluginChatLinkMatcher[]
): CommentMarkdownExtension {
  if (matchers.length === 0) {
    return base
  }
  const Span: ElementType = base.components.span ?? 'span'
  function PluginLinkSpan({
    node: _node,
    'data-orca-plugin-link': link,
    ...props
  }: SpanProps & { 'data-orca-plugin-link'?: string }): React.JSX.Element {
    const [pluginKey, linkId] = link?.split(' ') ?? []
    const text = textOf(props.children)
    if (!pluginKey || !linkId || !text) {
      return <Span {...props} />
    }
    return (
      <NativeChatPluginLink pluginKey={pluginKey} linkId={linkId} text={text}>
        {props.children}
      </NativeChatPluginLink>
    )
  }
  return {
    ...base,
    remarkPlugins: [
      ...base.remarkPlugins,
      () => (tree: Root) => markPluginChatLinks(tree, matchers)
    ],
    sanitizeAttributes: {
      ...base.sanitizeAttributes,
      span: [...(base.sanitizeAttributes.span ?? []), PLUGIN_CHAT_LINK_PROPERTY]
    },
    components: { ...base.components, span: PluginLinkSpan }
  }
}
