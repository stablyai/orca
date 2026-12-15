import { useBotForChat } from '@/components/bots/bot-workspace'
import { webhookUnknownBotName } from '@/components/bots/webhooks/webhook-copy'
import { automationHookId } from '../../../../../shared/automation-event-triggers'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { NativeChatAutomationReceipt } from './NativeChatAutomationReceipt'
import { NativeChatWebhookSetupCard } from './NativeChatWebhookSetupCard'

/** One automation this chat's agent created or edited, drawn alone (a chat's transcript joins
 *  neighbours into one receipt): a receipt of one, or a webhook's setup card. */
export function NativeChatAutomationSavedRow({
  saved
}: {
  saved: NonNullable<NativeChatMessage['automationSaved']>
}): React.JSX.Element {
  const owner = useNativeChatVisualOwner()
  const { automation } = saved
  const hookId = automationHookId(automation)
  const botName = useBotForChat(owner)?.name ?? webhookUnknownBotName()
  if (hookId && owner) {
    // Its URL is what the user needs next, so a webhook automation is a card, not a receipt row.
    return (
      <NativeChatWebhookSetupCard
        target={owner.target}
        hookId={hookId}
        botName={botName}
        name={automation.name}
      />
    )
  }
  return <NativeChatAutomationReceipt items={[{ saved }]} />
}
