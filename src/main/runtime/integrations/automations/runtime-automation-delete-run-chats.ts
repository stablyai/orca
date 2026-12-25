// Closes the new chats a deleted automation's runs own, unless shared or taken over by a person.
import type { Automation } from '../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../shared/bot-types'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredSessionSurfaceRuntime } from '../../agent-session/lifecycle/structured-agent-session-close'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'

export type DeletedAutomationRunChat = {
  sessionId: string
  automationId: string
  runId: string
  runMessageId: string
  botId?: string
}

export type CloseOwnedRunChats = (
  host: StructuredAgentSessionHost,
  chats: readonly DeletedAutomationRunChat[]
) => void | Promise<void>

export type CloseDeletedAutomationRunChatsGuards = {
  runtime: StructuredSessionSurfaceRuntime &
    Partial<Pick<OrcaRuntimeService, 'getExternalConversationSeam' | 'requireStore'>>
  bots: { list: () => readonly Bot[] }
  getExistingOrchestrationDb: () => OrchestrationDb | null
  listAutomations: () => readonly Automation[]
}

export async function closeDeletedAutomationRunChats(
  host: StructuredAgentSessionHost,
  chats: readonly DeletedAutomationRunChat[],
  guards?: CloseDeletedAutomationRunChatsGuards
): Promise<void> {
  await Promise.all(
    chats.map((chat) =>
      closeDeletedAutomationRunChat(host, chat, guards).catch((error: unknown) =>
        console.warn("[automations] could not close a deleted automation's run chat", {
          sessionId: chat.sessionId,
          error
        })
      )
    )
  )
}

async function closeDeletedAutomationRunChat(
  host: StructuredAgentSessionHost,
  chat: DeletedAutomationRunChat,
  guards: CloseDeletedAutomationRunChatsGuards | undefined
): Promise<void> {
  if (!host.deps.store.getConversation(chat.sessionId)) {
    return
  }
  if (
    host.deps.store.isSessionExplicitlyClosed(chat.sessionId) &&
    !host.hasSession(chat.sessionId) &&
    !host.reads.agentStarting(chat.sessionId)
  ) {
    dismissRestartOffer(host, chat.sessionId)
    return
  }
  if (await sharedOrBotChat(host, chat, guards)) {
    return
  }
  if (await hasHumanTakeover(host, chat)) {
    return
  }
  const { closeStructuredAgentSessionChild } =
    await import('../../agent-session/lifecycle/structured-agent-session-close')
  const outcome = await closeStructuredAgentSessionChild(chat.sessionId, {
    evictedBy: 'automation-deleted',
    ...(guards ? { runtime: guards.runtime } : {}),
    closesHeldTab: true
  })
  if (!host.hasSession(chat.sessionId)) {
    const [{ providerRelayPlacedRun }, { keptProviderRelay, stopListedDedicatedProviderRelay }] =
      await Promise.all([
        import('../../../provider-relay/provider-relay-placed-records'),
        import('../../../provider-relay/app-provider-relays')
      ])
    const current = host.deps.store.getRecord(chat.sessionId)
    if ((current && providerRelayPlacedRun(current)) || keptProviderRelay(chat.sessionId)) {
      const stopped = await stopListedDedicatedProviderRelay(chat.sessionId)
      if (!stopped) {
        console.warn("[automations] could not stop a deleted automation's kept relay", {
          sessionId: chat.sessionId
        })
      }
    }
  }
  if (!outcome.stopped && !outcome.whenStartEnds) {
    dismissRestartOffer(host, chat.sessionId)
  }
}

function dismissRestartOffer(host: StructuredAgentSessionHost, sessionId: string): void {
  void host.restartResume.dismiss([sessionId]).catch((error: unknown) => {
    console.warn("[automations] could not dismiss a deleted automation's restart offer", {
      sessionId,
      error
    })
  })
}

async function sharedOrBotChat(
  host: StructuredAgentSessionHost,
  chat: DeletedAutomationRunChat,
  guards: CloseDeletedAutomationRunChatsGuards | undefined
): Promise<boolean> {
  if (!guards) {
    return false
  }
  const [
    { createChatOrcaSessionIdResolver },
    { conversationRecordReader },
    { isBotGroupMemberSession },
    { botHomeOfSession },
    { isBotSessionThreadLinked }
  ] = await Promise.all([
    import('../../orchestration/addressing/session-lineage/canonical-orca-session-id'),
    import('../../orchestration/addressing/session-lineage/structured-session-lineage'),
    import('../../../../shared/bots/bot-group'),
    import('../../../../shared/bots/bot-home-of'),
    import('../../../bots/bot-chat-replacement')
  ])
  const rootOf = createChatOrcaSessionIdResolver(conversationRecordReader(host.deps.store))
  const root = rootOf(chat.sessionId)
  if (isBotGroupMemberSession(chat.sessionId) || isBotGroupMemberSession(root)) {
    return true
  }
  const bot = guards.bots.list().find((entry) => entry.id === chat.botId)
  if (bot && botHomeOfSession(bot, root, rootOf) !== null) {
    return true
  }
  const actsFor = guards
    .getExistingOrchestrationDb()
    ?.botConversationActsFor.getBotConversationActsFor(root)
  if (actsFor && actsFor.automationId !== chat.automationId) {
    return true
  }
  if (
    isBotSessionThreadLinked(guards.runtime, chat.sessionId) ||
    isBotSessionThreadLinked(guards.runtime, root)
  ) {
    return true
  }
  if (
    guards
      .listAutomations()
      .some(
        (automation) =>
          automation.id !== chat.automationId &&
          (automation.bot?.chat?.sessionId === chat.sessionId ||
            automation.bot?.chat?.sessionId === root)
      )
  ) {
    return true
  }
  return guards.runtime.chatTabPeople(chat.sessionId).some((person) => person !== 'owner')
}

async function hasHumanTakeover(
  host: StructuredAgentSessionHost,
  chat: DeletedAutomationRunChat
): Promise<boolean> {
  const [
    { journalSqlReads },
    { queuedByPersonInOrca },
    { RESTART_CONTINUATION_ROW_PREFIX },
    { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
  ] = await Promise.all([
    import('../../../native-chat/agent-session-journal/journal-sql-reads'),
    import('../../../native-chat/agent-session-journal/queued-messages/queued-message-table'),
    import('../../../../shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'),
    import('../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut')
  ])
  try {
    const reads = journalSqlReads(host.deps.journalDatabase.readers, chat.sessionId)
    const [queue, sends] = await Promise.all([
      reads.queue({ kind: 'list', facts: { reopenFloor: null } }),
      reads.sendFingerprints()
    ])
    if (queue.kind !== 'list' || queue.cards.some(queuedByPersonInOrca)) {
      return true
    }
    if (
      sends.length <= 1 &&
      (sends.length === 0 ||
        sends[0]!.clientMessageId === chat.runMessageId ||
        chat.botId === undefined)
    ) {
      return false
    }
    const linked = await reads.input({ kind: 'linked-to', messageId: chat.runMessageId })
    const ownIds = new Set([
      chat.runMessageId,
      ...linked.submissions.map((submission) => submission.clientMessageId)
    ])
    const otherIds = sends
      .map((send) => send.clientMessageId)
      .filter((id) => !ownIds.has(id) && !id.startsWith(RESTART_CONTINUATION_ROW_PREFIX))
    if (otherIds.length === 0) {
      return false
    }
    const items = await reads.historySourceItems(otherIds)
    return items.some(({ body }) => {
      if (
        body.kind !== 'message' ||
        body.role !== 'user' ||
        body.from !== undefined ||
        body.origin !== undefined
      ) {
        return false
      }
      const text = body.blocks
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('\n')
        .trim()
      return text !== NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
    })
  } catch {
    return true
  }
}
