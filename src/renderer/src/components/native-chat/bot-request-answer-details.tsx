import { useMemo } from 'react'
import { answerPreviewLine } from '#shared/agent-session/view/messages/agent-message-preview-line'
import type { Bot } from '#shared/bot-types'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { BotMentionHostText } from '@/components/bots/hosts/BotMentionHostBadge'
import { NativeChatMarkdown } from './markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from './markdown/code/NativeChatCodeBlock'

export const answeredBotFace = (bot: Bot) => (
  <BotAvatar bot={bot} className="size-3.5 rounded-sm border-0 text-3xs" />
)

/** Read once per answer, however often its card redraws. */
export function useAnswerLine(answer: string | null): string | null {
  return useMemo(() => answer && answerPreviewLine(answer), [answer])
}

/** What a request card's line opens: the computer it went to, the question and the whole answer. */
export function botRequestDetails(
  cardId: string,
  subject: string,
  answer: string | null,
  computer?: string
): React.JSX.Element | null {
  const answerMarkdown = (content: string) => (
    <NativeChatMarkdown
      rowKey={cardId}
      content={content}
      variant="document"
      className="text-sm [&>:first-child]:mt-0 [&>:last-child]:mb-0"
      renderCodeBlock={NativeChatCodeBlock}
    />
  )
  return subject || answer || computer ? (
    <>
      {computer ? <BotMentionHostText label={computer} /> : null}
      {subject ? <p className="text-chat-foreground-faint">{subject}</p> : null}
      {answer ? answerMarkdown(answer) : null}
    </>
  ) : null
}
