// Text a plugin's `contributes.chatLinks` pattern matches becomes a link its worker answers.
import { isValidElement, useMemo, type ComponentPropsWithoutRef, type ElementType } from 'react'
import type { Root } from 'mdast'
import type { ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import {
  markPluginChatLinks,
  PLUGIN_CHAT_LINK_PROPERTY,
  type PluginChatLinkMatcher
} from '#shared/plugins/contributions/plugin-chat-link-matcher'
import { NativeChatPluginLink } from '../links/plugin-links/NativeChatPluginLink'
import { usePluginChatLinkMatchers } from '../links/plugin-links/plugin-chat-link-store'

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

function textOf(children: React.ReactNode): string {
  if (typeof children === 'string') {
    return children
  }
  // Why into elements: the word fade wraps the matched text in its own.
  if (isValidElement<{ children?: React.ReactNode }>(children)) {
    return textOf(children.props.children)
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

/** The chat's extension with the open plugins' chat links; only the document variant links. */
export function useNativeChatPluginLinks(
  base: CommentMarkdownExtension,
  enabled: boolean
): CommentMarkdownExtension {
  const matchers = usePluginChatLinkMatchers(enabled)
  return useMemo(() => withNativeChatPluginLinks(base, matchers), [base, matchers])
}
