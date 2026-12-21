import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export async function readStructuredConversationMarkdown(
  target: RuntimeClientTarget | null,
  sessionId: string
) {
  if (!target) {
    throw new Error('Chat host unavailable')
  }
  const { callStructuredAgentSession } =
    await import('@/runtime/native-chat/requests/structured-agent-session-call')
  return callStructuredAgentSession<string>(target, 'agentSession.conversationMarkdown', {
    sessionId
  })
}

export function ConversationMarkdownMenuItem({
  read,
  menuKind
}: {
  read: () => Promise<string>
  menuKind: 'context' | 'dropdown'
}) {
  const t = useTranslate()
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  async function copy() {
    const failureMessage = t(
      'chat.copyConversation.failed',
      'Could not copy the full conversation.'
    )
    try {
      const text = await read()
      if (!text) {
        toast.info(t('chat.copyConversation.empty', 'No messages to copy.'))
        return
      }
      await copyClipboardText({
        text,
        failureMessage,
        successMessage: t('chat.copyConversation.copied', 'Conversation copied.')
      })
    } catch {
      toast.error(t('chat.copyConversation.unavailable', 'The full conversation is unavailable.'))
    }
  }
  return (
    <Item onSelect={() => void copy()}>
      <Copy className="size-3.5" />
      {t('chat.copyConversation.markdown', 'Copy conversation as Markdown')}
    </Item>
  )
}
