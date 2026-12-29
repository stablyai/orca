import { isNewWorkPaused } from '#shared/settings/new-work-pause'
import { botItemOwnerOfMail } from '../../../bots/items/bot-item-owner-admission'
import { botItemOfReport } from '../../../bots/items/bot-item-report-fact'
import { botChatWorkChoiceTexts } from '../../../bots/chats/bot-chat-work-choice-texts'
import { chatMailPlace } from '../../../external-conversations/external-conversation-links'
import { lazyBotMailOwner } from '../../construction/lazy-bot-runtime-hosts'
import { chatReplyFollowUp } from '../../rpc/methods/orchestration/messaging/reply-follow-up'
import { chatOrcaCli } from '../workers/launch/orchestration-cli-command'
import type { AgentMailDeps } from './agent-mail-contract'
import type { OrchestrationMailboxNotificationCoordinator } from './notifications/mailbox-notification-coordinator'
import type { RuntimeMessageWaiter } from './runtime-message-waiters'
import type { RuntimeOrchestrationSenderNames } from './senders/runtime-orchestration-sender-names'
import {
  OrchestrationStructuredMailboxPointerDelivery,
  type StructuredPointerTarget
} from './structured-pointer/structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from './structured-pointer/structured-mailbox-pointer-host'

/** Puts mail into chats as queued messages, with what each card shows of its sender and its reply. */
export function createChatMailDelivery(
  { host, orchestration, input, bots }: AgentMailDeps,
  parts: {
    chatOf: (mailbox: string) => StructuredPointerTarget | null
    redeliver: (mailbox: string) => void
    notifications: () => OrchestrationMailboxNotificationCoordinator<RuntimeMessageWaiter>
    senderNames: RuntimeOrchestrationSenderNames
  }
): OrchestrationStructuredMailboxPointerDelivery<RuntimeMessageWaiter> {
  const owner = lazyBotMailOwner(host.service)
  return new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => orchestration.openedDb,
    getMessageWaiters: (mailbox) => input.messageWaiters.get(mailbox),
    resolveStructuredTarget: parts.chatOf,
    redeliver: parts.redeliver,
    escalationAdmission: (...admission) => parts.notifications().escalation(...admission),
    getCliCommand: chatOrcaCli,
    replyFollowUp: chatReplyFollowUp(host.service),
    reportItem: botItemOfReport(bots.botItems),
    itemOwner: botItemOwnerOfMail(() => bots.records.list()),
    statusRule: (sessionId) =>
      botChatWorkChoiceTexts(bots.records, sessionId, () => orchestration.openedDb).questions
        .agentStatus,
    conversationPlace: (sessionId, from) =>
      host.store ? chatMailPlace(host.store, sessionId, from) : null,
    senderSnapshotReader: () => parts.senderNames.snapshotReader(),
    senderSnapshot: (party, reportedDispatchId, recorded) =>
      parts.senderNames.snapshotOf(party, reportedDispatchId, recorded),
    host: createStructuredMailboxPointerHost({
      ...owner,
      mailHeld: (...chat) => isNewWorkPaused(host.store?.getSettings?.()) || owner.mailHeld(...chat)
    })
  })
}
