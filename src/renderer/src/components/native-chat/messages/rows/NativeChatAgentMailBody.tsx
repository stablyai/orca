import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { isAgentRequestPayload } from '../../../../../../shared/agent-session/view/messages/mail-payload-display-text'
import type { FoldedMailItem } from '../../../../../../shared/agent-session/view/messages/folded-mail-card'
import { NativeChatIncomingBotReply } from '../../NativeChatBotRequestCard'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { NativeChatTextAttachments } from '../../media/text/NativeChatTextAttachments'

/** The payload identifies a candidate only. The host decides whether its reply belongs here. */
export function singleBotRequestId(
  message: NativeChatMessage,
  from: AgentMessageSource
): string | null {
  const mail = orchestrationMailNotice(from)?.messages
  const entry = mail?.length === 1 ? mail[0] : undefined
  const payload = entry?.content?.payload
  const block = message.blocks[0]
  return !message.queued &&
    entry &&
    payload &&
    block?.type === 'text' &&
    isAgentRequestPayload(block.text.slice(...payload))
    ? entry.messageId
    : null
}

export function NativeChatAgentMailBody({
  message,
  text,
  textAttachmentContent,
  runtimeContext,
  requestId
}: {
  message: NativeChatMessage
  text: string
  textAttachmentContent?: string
  runtimeContext?: RuntimeFileOperationArgs | null
  requestId: string | null
}): React.JSX.Element {
  return (
    <>
      <NativeChatTextAttachments
        content={textAttachmentContent ?? text}
        structured={textAttachmentContent !== undefined}
        hideTokens={false}
        runtimeContext={runtimeContext}
        renderText={() => (
          <NativeChatMarkdown
            rowKey={message.id}
            data-native-chat-find-entry={message.id}
            content={text}
            variant="document"
            className="text-sm"
            renderCodeBlock={NativeChatCodeBlock}
          />
        )}
      />
      {requestId ? (
        <NativeChatIncomingBotReply messageId={requestId} timestamp={message.timestamp} />
      ) : null}
    </>
  )
}

export function FoldedAgentMailBody({
  item,
  message
}: {
  item: FoldedMailItem
  message: NativeChatMessage
}): React.JSX.Element | null {
  const reply =
    !message.queued && (item.type === 'question' || item.type === 'handoff') ? (
      <NativeChatIncomingBotReply messageId={item.messageId} timestamp={message.timestamp} />
    ) : null
  if (!item.body) {
    return reply ? <div className="ml-6">{reply}</div> : null
  }
  return (
    <div className="mt-0.5 mb-1 ml-6 rounded-md bg-foreground/[0.035] px-2 py-1.5 text-sm dark:bg-foreground/[0.045]">
      <NativeChatMarkdown
        rowKey={`${item.messageId}:body`}
        content={item.body}
        variant="document"
        className="text-sm"
        renderCodeBlock={NativeChatCodeBlock}
      />
      {reply}
    </div>
  )
}
