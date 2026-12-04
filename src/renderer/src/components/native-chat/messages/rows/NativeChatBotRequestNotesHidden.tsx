import { useTranslate } from '@/i18n/use-translate'
import type { BotRequestMailPurpose } from '../../../../../../shared/agent-session/view/messages/bot-request-mail'
import { botRequestHandoffMeaning, botRequestNotesHidden } from './use-bot-request-mail'

/** Under a verified question or handoff, never cut: what a handoff means, and that Copy keeps Orca's
 *  hidden notes. Row chrome, not the message, so Find counts only what the message says. */
export function NativeChatBotRequestNotesHidden({
  purpose
}: {
  purpose: BotRequestMailPurpose
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-native-chat-find-skip=""
      className="mt-1.5 space-y-0.5 text-xs text-chat-foreground-faint"
    >
      {purpose === 'handoff' ? <p>{botRequestHandoffMeaning(t)}</p> : null}
      <p>{botRequestNotesHidden(t)}</p>
    </div>
  )
}
