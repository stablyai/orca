import { useMemo, useState, type ComponentPropsWithoutRef } from 'react'
import type { ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import {
  NATIVE_CHAT_VISUAL_TITLE_MAX_LENGTH,
  NATIVE_CHAT_CARD_DIRECTIVE_MARKER,
  NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER,
  isNativeChatCardFileName,
  isNativeChatVisualFileName
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import { WEBHOOK_HOOK_ID_PATTERN } from '../../../../../../shared/connector-webhook-contract'
import { NativeChatInlineVisual } from './NativeChatInlineVisual'
import { NativeChatWebhookCard } from '../../NativeChatWebhookCard'
import { NativeChatCardFileBlock } from '../cards/NativeChatCardBlock'
import type { NativeChatVisualOwner } from './native-chat-visual-owner'
import { useNativeChatVisualOwner } from './native-chat-visual-owner'
import {
  NATIVE_CHAT_VISUAL_PLACEHOLDER_PROPERTIES,
  nativeChatVisualRemarkPlugins
} from './native-chat-visual-markdown-syntax'

type DivProps = ComponentPropsWithoutRef<'div'> & ExtraProps

function placeholderAttributes(props: DivProps): {
  nonce: unknown
  file: unknown
  title: unknown
  hook: unknown
  card: unknown
} {
  return {
    card: 'data-orca-visual-card' in props ? props['data-orca-visual-card'] : undefined,
    nonce: 'data-orca-visual' in props ? props['data-orca-visual'] : undefined,
    file: 'data-orca-visual-file' in props ? props['data-orca-visual-file'] : undefined,
    title: 'data-orca-visual-title' in props ? props['data-orca-visual-title'] : undefined,
    hook: 'data-orca-visual-hook' in props ? props['data-orca-visual-hook'] : undefined
  }
}

function newNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function createVisualExtension(
  owner: NativeChatVisualOwner,
  nonce: string
): CommentMarkdownExtension {
  function VisualPlaceholder({ node: _node, ...props }: DivProps): React.JSX.Element {
    const { nonce: placeholderNonce, file, title, hook, card } = placeholderAttributes(props)
    if (placeholderNonce === nonce && typeof card === 'string' && isNativeChatCardFileName(card)) {
      return <NativeChatCardFileBlock file={card} />
    }
    // Only the parser's own placeholders carry this message's nonce; the fields are re-checked anyway.
    if (
      placeholderNonce === nonce &&
      typeof hook === 'string' &&
      WEBHOOK_HOOK_ID_PATTERN.test(hook)
    ) {
      return <NativeChatWebhookCard owner={owner} hookId={hook} />
    }
    if (
      placeholderNonce !== nonce ||
      typeof file !== 'string' ||
      !isNativeChatVisualFileName(file) ||
      (title !== undefined &&
        (typeof title !== 'string' || title.length > NATIVE_CHAT_VISUAL_TITLE_MAX_LENGTH))
    ) {
      return <div {...props} />
    }
    return (
      <NativeChatInlineVisual
        owner={owner}
        file={file}
        title={typeof title === 'string' && title.length > 0 ? title : null}
      />
    )
  }
  return {
    remarkPlugins: nativeChatVisualRemarkPlugins(nonce),
    extraFlowSyntaxMarkers: [
      NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER,
      NATIVE_CHAT_CARD_DIRECTIVE_MARKER
    ],
    sanitizeAttributes: { div: [...NATIVE_CHAT_VISUAL_PLACEHOLDER_PROPERTIES] },
    components: { div: VisualPlaceholder }
  }
}

/** Keep the structured message’s extension stable so streaming preserves its mounted visual frame. */
export function useNativeChatVisualMarkdownExtension(
  messageId: string | undefined
): CommentMarkdownExtension | undefined {
  const owner = useNativeChatVisualOwner()
  const [nonce] = useState(newNonce)
  return useMemo(
    () => (owner && messageId ? createVisualExtension(owner, nonce) : undefined),
    [messageId, nonce, owner]
  )
}
