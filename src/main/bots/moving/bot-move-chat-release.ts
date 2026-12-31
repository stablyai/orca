// What still holds a carried conversation on the computer it arrives at: the chats a bot had here
// before it moved away, or those an earlier try of this move closed. A conversation is one chat's, so
// they go first. Their content is in the package.
import type { Bot } from '#shared/bot-types'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { agentSessionLeaseIsReleased } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { listStructuredProviderSessionOwnership } from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { clearSuccessor } from '../../runtime/agent-session/records/agent-session-sender-identity-revision'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { forgetHostNativeChats } from '../../workspaces/cleanup/chat-history/deleted-workspace-native-chats'
import { closeBotSession } from '../chats/bot-chat-replacement'
import { requireStructuredHost } from '../hosts/bot-structured-host'
import type { BotMoveChat } from './bot-move-chats'

/** Only chats at rest whose workspace is gone, or is this paused new bot's own, are released; any
 *  other holder stays, and opening the chat is then refused. */
export async function releaseBotMoveConversations(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chats: readonly BotMoveChat[]
): Promise<void> {
  const host = await requireStructuredHost(runtime)
  const { store } = host.deps
  const carried = new Set(chats.map((chat) => chat.providerSessionId))
  const isLeftover = ({ location, sessionId, lease }: AgentSessionRecord): boolean => {
    const workspaceId = folderIdOfSelector(location.workspaceId)
    return (
      workspaceId !== undefined &&
      agentSessionLeaseIsReleased(lease) &&
      sessionId !== bot.chatSessionId &&
      (workspaceId === bot.folderWorkspaceId ||
        !runtime.parts.host
          .requireStore()
          .getFolderWorkspaces()
          .some((workspace) => workspace.id === workspaceId))
    )
  }
  const holders = new Set(
    listStructuredProviderSessionOwnership(store.listConversations())
      .filter((owner) => owner.role === 'head' && carried.has(owner.providerSessionId))
      .map((owner) => owner.sessionId)
  )
  const records = store.listRecords()
  // A chat goes only after the one its /clear continued in, which may have no conversation yet.
  for (const record of records) {
    const next = holders.has(record.sessionId) ? clearSuccessor(record) : null
    if (next && store.getRecord(next)?.providerHandleChain.length === 0) {
      holders.add(next)
    }
  }
  const leftovers = records.filter((record) => holders.has(record.sessionId) && isLeftover(record))
  // Packing read each chat's history, which leaves it open in memory; an open one is never forgotten.
  for (const { sessionId } of leftovers) {
    if (host.hasSession(sessionId)) {
      await closeBotSession(runtime, sessionId, 'bot-move-undone')
    }
  }
  if (leftovers.length > 0) {
    await forgetHostNativeChats(leftovers, async (chat) => isLeftover(chat), undefined, 0)
  }
}
