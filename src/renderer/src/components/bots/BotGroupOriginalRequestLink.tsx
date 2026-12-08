import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { useBotTranscriptFollow } from './use-bot-transcript-follow'

export function BotGroupOriginalRequestLink({
  message,
  follow
}: {
  message: Pick<BotGroupMessage, 'rootRequestId'>
  follow: Pick<ReturnType<typeof useBotTranscriptFollow>, 'contentRef' | 'scrollMessageToTop'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const requestId = message.rootRequestId
  if (!requestId) {
    return null
  }
  return (
    <Button
      variant="link-muted"
      size="inlineText"
      onClick={() => {
        const original = follow.contentRef.current?.querySelector<HTMLElement>(
          `[data-bot-group-message-id="${CSS.escape(requestId)}"]`
        )
        if (original) {
          follow.scrollMessageToTop(original)
        }
      }}
    >
      {t('components.native-chat.reply.showOriginal', 'Show the original message')}
    </Button>
  )
}
