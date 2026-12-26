import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botItemOwnerOfMail } from '../../../bots/items/bot-item-owner-admission'
import { botItemOfReport } from '../../../bots/items/bot-item-report-fact'
import { chatMailPlace } from '../../../external-conversations/external-conversation-links'
import { lazyBotMailOwner } from '../../construction/lazy-bot-runtime-hosts'
import { chatReplyFollowUp } from '../../rpc/methods/orchestration/messaging/reply-follow-up'
import { structuredWorkerIdentities } from '../terminal-authority/structured-sessions/structured-worker-identity'
import { localOrchestrationCliCommand } from '../workers/launch/orchestration-cli-command'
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
  return new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => orchestration.openedDb,
    getMessageWaiters: (mailbox) => input.messageWaiters.get(mailbox),
    resolveStructuredTarget: parts.chatOf,
    redeliver: parts.redeliver,
    escalationAdmission: (...admission) => parts.notifications().escalation(...admission),
    getCliCommand: localOrchestrationCliCommand,
    nativeReportingRole: (sessionId, dispatchId) => {
      const record = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
      if (!record || record.provider !== 'antigravity') {
        return null
      }
      if (dispatchId !== null || structuredWorkerIdentities.getBySessionId(sessionId) !== null) {
        return 'worker'
      }
      const isBotHome = bots.bots
        .list()
        .some((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === record.location.workspaceId)
      return isBotHome ? 'bot' : null
    },
    replyFollowUp: chatReplyFollowUp(host.service),
    reportItem: botItemOfReport(bots.botItems),
    itemOwner: botItemOwnerOfMail(() => bots.bots.list()),
    conversationPlace: (sessionId, from) =>
      host.store ? chatMailPlace(host.store, sessionId, from) : null,
    senderSnapshotReader: () => parts.senderNames.snapshotReader(),
    senderSnapshot: (party, reportedDispatchId, recorded) =>
      parts.senderNames.snapshotOf(party, reportedDispatchId, recorded),
    host: createStructuredMailboxPointerHost(lazyBotMailOwner(host.service))
  })
}
