import { NativeChatTypedByQueuedLine } from '@/components/native-chat/NativeChatTypedByTag'
import { NativeChatAgentMessageSenders } from '@/components/native-chat/messages/agent-senders/NativeChatAgentMessageSenders'
import { useTranslate } from '@/i18n/use-translate'
import { ORCA_SENDER } from '#shared/native-chat/input/queued-messages/queued-message-edit'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

/** Who queued a message the viewer did not type: another agent, an automation, a bot item or another person. */
export function QueuedMessageSender({
  card,
  typist,
  chatWorktreeId
}: {
  card: Pick<QueuedMessageCard, 'from' | 'orca' | 'automationRun' | 'itemOwner'>
  /** Set only when the typist is not the viewer. */
  typist: QueuedMessageCard['typist']
  chatWorktreeId: string | null
}): React.JSX.Element {
  const t = useTranslate()
  if (card.from) {
    return <NativeChatAgentMessageSenders from={card.from} chatWorktreeId={chatWorktreeId} queued />
  }
  if (card.orca) {
    return (
      <div className="text-xs text-chat-foreground-faint">
        {card.automationRun
          ? t('components.native-chat.queuedMessages.automationSender', 'Automation')
          : ORCA_SENDER}
      </div>
    )
  }
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2">
      {card.itemOwner ? (
        <NativeChatAgentMessageSenders
          itemOwner={card.itemOwner}
          chatWorktreeId={chatWorktreeId}
          queued
        />
      ) : null}
      {typist ? <NativeChatTypedByQueuedLine typist={typist} /> : null}
    </div>
  )
}
