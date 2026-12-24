import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { agentMessageHeading } from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { agentMessageTranscriptText } from '../../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { ItemChip } from '../../bot-items/NativeChatBotItemNoteRow'
import { NativeChatMessageTimestamp } from './NativeChatMessageTimestamp'
import { agentMessageRowLead } from './agent-message-row-lead'

/** The earlier rows an agent message row stands for; they draw nowhere else. */
export function NativeChatMergedAgentMessages({
  merged,
  newerLead
}: {
  merged: readonly NativeChatMessage[]
  newerLead: string
}): React.JSX.Element {
  return (
    <>
      {merged.map((earlier) => (
        <MergedAgentMessage key={earlier.id} message={earlier} newerLead={newerLead} />
      ))}
    </>
  )
}

/** An earlier message about the same Dispatch, under the newer row it merged into: its time (and
 *  its lead when it differs, as "Started", with the items its start was for), then its words. */
function MergedAgentMessage({
  message,
  newerLead
}: {
  message: NativeChatMessage
  newerLead: string
}): React.JSX.Element {
  const t = useTranslate()
  const from = message.from
  const heading = from && agentMessageHeading(from, message)
  const text = agentMessageTranscriptText(message.blocks, from, message.shortened)
  return (
    <>
      <p className="flex min-w-0 items-center gap-1 text-xs text-chat-foreground-faint">
        {heading && agentMessageRowLead(heading, t) !== newerLead ? (
          <span>{agentMessageRowLead(heading, t, true)}</span>
        ) : null}
        {message.agentStartItems?.length ? (
          <>
            <span>{t('components.native-chat.agentMessage.row.forItems', 'for')}</span>
            {message.agentStartItems.map((item) => (
              <ItemChip key={item.uid} item={item} />
            ))}
          </>
        ) : null}
        <NativeChatMessageTimestamp timestamp={message.timestamp} />
      </p>
      {text.trim() ? (
        <NativeChatMarkdown
          rowKey={message.id}
          data-native-chat-find-entry={message.id}
          content={text}
          variant="document"
          className="text-sm"
          renderCodeBlock={NativeChatCodeBlock}
        />
      ) : null}
    </>
  )
}
