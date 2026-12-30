import { createContext, useContext } from 'react'
import type { AutomationResultNote } from '#shared/bots/automations/bot-automation-result-note'
import {
  connectorAskerPlaceLabel,
  sentPostAsker
} from '#shared/connectors/connector-message-asker-view'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import type { BotChatIdentity } from '../../../bots/chats/use-bot-chat-identity'
import { NativeChatWorkingStatus } from '../../conversation/turns/NativeChatWorkingStatus'
import { NativeChatLoadedMessagesContext } from '../../tools/tasks/native-chat-launch-call-context'
import { NativeChatAssistantMessageRow } from './NativeChatAssistantMessageRow'
import type { MessageRowProps } from './NativeChatMessageRow'

export const NativeChatSentPostBotContext = createContext<BotChatIdentity | null | undefined>(null)

/** What the bot sent into this conversation from another chat, as its message. No turn here wrote
 *  it, so the place stands where a turn's time does, and there is nothing to fork. */
export function NativeChatSentPostRow({
  props,
  note,
  rowRef
}: {
  props: MessageRowProps
  note: AutomationResultNote
  rowRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const bot = useContext(NativeChatSentPostBotContext)
  const loaded = useContext(NativeChatLoadedMessagesContext)
  const asker = sentPostAsker(note, loaded.findLast((row) => row.asker)?.asker)
  const place = asker
    ? t('components.native-chat.connectorAsker.captionPlace', 'via {{place}}', {
        place: connectorAskerPlaceLabel(asker, t)
      })
    : null
  const message: NativeChatMessage = { ...props.message, role: 'assistant', timestamp: note.at }
  return (
    <div className="flex flex-col gap-4">
      <NativeChatWorkingStatus bot={bot} pendingLabel={place} startedAt={null} />
      <NativeChatAssistantMessageRow
        props={{ ...props, message, endsResponse: true, latestResponse: false, fork: undefined }}
        content={deriveNativeChatRowContent(message.blocks)}
        run={undefined}
        rowRef={rowRef}
      />
    </div>
  )
}
