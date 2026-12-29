import { isNativeChatAgent } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { BotConversationActsForSources } from '../../bots/access/bot-conversation-acts-for'
import type { BotController } from '../../bots/core/bot-controller'
import { readBotConversationActsFor } from '../../bots/access/bot-conversation-acts-for'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createChatOrcaSessionIdResolver } from '../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { conversationRecordReader } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabClosedCheck } from '../orchestration/mailbox/routing/structured-session-mail-address'
import { structuredWorkerProcessIncarnation } from '../orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import type { LarkOwnerDmChats } from '../../lark/lark-owner-dm-route'

export function runtimeLarkOwnerDmChats(
  runtime: BotConversationActsForSources & {
    parts: { bots: { records: Pick<BotController, 'list'> } }
  }
): LarkOwnerDmChats {
  const read = (botId: string, sessionId: string) => {
    const bot = runtime.parts.bots.records.list().find((b) => b.id === botId)
    const store = getStructuredAgentSessionHost()?.deps.store
    const record = store?.getConversation(sessionId)
    if (
      !bot ||
      !store ||
      !record ||
      !isOrcaSessionId(sessionId) ||
      !isNativeChatAgent(record.provider) ||
      record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      record.location.workspaceId !== folderWorkspaceKey(bot.folderWorkspaceId) ||
      sessionTabClosedCheck(conversationRecordReader(store))(sessionId)
    ) {
      return null
    }
    const root = createChatOrcaSessionIdResolver(conversationRecordReader(store))(sessionId)
    const db = runtime.parts.orchestration.getExistingOrchestrationDb()
    if (
      db?.dispatchLookup.hasRecordedStructuredWorkerSession(
        root,
        structuredWorkerProcessIncarnation(root)
      )
    ) {
      return null
    }
    const custody = readBotConversationActsFor(runtime, root)
    if (
      custody
        ? custody.listHolder !== undefined ||
          !custody.actsFor.length ||
          !custody.actsFor.every((a) => a.kind === 'owner')
        : bot.chatSessionId !== sessionId
    ) {
      return null
    }
    return {
      worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
      sessionId,
      agent: record.provider,
      bot: { kind: 'bot' as const, botId },
      title: record.conversationName || record.providerConversationTitle?.title || sessionId
    }
  }
  return {
    list: (botId) => {
      const bot = runtime.parts.bots.records.list().find((b) => b.id === botId)
      const store = getStructuredAgentSessionHost()?.deps.store
      if (!bot || !store) {
        return []
      }
      const reader = conversationRecordReader(store)
      const records =
        reader.listRecordsInWorkspace?.(folderWorkspaceKey(bot.folderWorkspaceId)) ??
        reader.listRecords()
      return records.flatMap((record) => {
        const chat = read(botId, record.sessionId)
        return chat ? [{ sessionId: chat.sessionId, title: chat.title }] : []
      })
    },
    resolve: (botId, selection) => {
      const id =
        selection.mode === 'home'
          ? runtime.parts.bots.records.list().find((b) => b.id === botId)?.chatSessionId
          : selection.sessionId
      return id ? read(botId, id) : null
    }
  }
}
