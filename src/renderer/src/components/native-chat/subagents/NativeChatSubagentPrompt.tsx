import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_OWN_MESSAGE_SIDE_CLASS } from '../appearance/native-chat-appearance-style'
import { cn } from '@/lib/class-names'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { NativeChatUserBubble } from '../messages/rows/NativeChatUserBubble'
import { NativeChatUserMessageFold } from '../messages/rows/NativeChatUserMessageFold'

/** Opens a subagent's view with the task it was given, as the message that started its chat. */
export function NativeChatSubagentPrompt({
  agentId,
  prompt
}: {
  agentId: string
  prompt: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section
      aria-label={t('components.native-chat.subagents.prompt', 'Prompt')}
      className={cn('flex flex-col', NATIVE_CHAT_OWN_MESSAGE_SIDE_CLASS)}
    >
      <NativeChatUserBubble className="select-text">
        <NativeChatUserMessageFold
          messageId={`subagent-prompt:${agentId}`}
          markdown={prompt}
          className="-mx-3.5 px-3.5"
        >
          <NativeChatMarkdown
            rowKey={`subagent-prompt:${agentId}`}
            content={prompt}
            variant="document"
            className="native-chat-subagent-prompt text-sm"
            renderCodeBlock={NativeChatCodeBlock}
          />
        </NativeChatUserMessageFold>
      </NativeChatUserBubble>
    </section>
  )
}
