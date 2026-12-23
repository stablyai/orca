// A settled worker whose chat is busy again: its row runs while it does; the Dispatch stays settled.
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import {
  botChatHomeRow,
  ownerHomeRowId,
  type BotChatHostFacts
} from '../../../shared/bots/chat-tree/bot-chat-tree-homes'
import type { BotChatTreePlaced } from '../../../shared/bots/chat-tree/bot-chat-tree-model'
import type { BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import {
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { latestDispatchOfSessions } from '../../runtime/orchestration/db/dispatch-context/dispatch-links-by-id'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { chatLive } from './bot-chat-tree-rows'

export function withFollowUps(
  placed: readonly BotChatTreePlaced[],
  input: {
    chats: readonly BotChatHostFacts[]
    shownChatIds: ReadonlySet<string>
    rowByPaneKey: ReadonlyMap<string, AgentStatusIpcPayload>
    store: AgentSessionRecordReader | null
    db: () => OrchestrationDb
    rootOf: (sessionId: string) => string
    homeOf?: (chatId: string) => BotHomeOf
  }
): BotChatTreePlaced[] {
  return placed.map((entry) => {
    const { dispatch } = entry
    const sessionId = dispatch.workerSessionId
    // Only this host's session rows are evidence; a terminal pane may since run something else.
    if (
      !dispatch.settled ||
      !sessionId ||
      dispatch.serverEnvironmentId ||
      dispatch.hostEnvironmentId ||
      // A chat with its own row already shows its activity there.
      input.shownChatIds.has(input.rootOf(sessionId))
    ) {
      return entry
    }
    const running = resolveLineageRunningSession(input.store, sessionId)
    const row = input.rowByPaneKey.get(
      chatPaneKey(running.kind === 'unverifiable' ? sessionId : running.sessionId)
    )
    const live = chatLive(row)
    if (
      !row ||
      live === 'idle' ||
      latestDispatchOfSessions(input.db(), running.lineage) !== dispatch.id
    ) {
      return entry
    }
    const followUp = {
      state: live === 'needs-you' ? ('needs-you' as const) : ('running' as const),
      since: row.stateStartedAt
    }
    const revived = { ...entry, dispatch: { ...dispatch, followUp } }
    // A closed chat's running worker waits under Home, as an open Dispatch's does.
    const chat = input.chats.find((candidate) => candidate.chatId === entry.chatId)
    if (!chat?.closed) {
      return revived
    }
    const owner = input.homeOf?.(chat.chatId) ?? 'owner'
    const chatId = botChatHomeRow(input.chats, ownerHomeRowId(input.chats), owner)
    return { ...revived, chatId, note: 'from-closed-chat' as const }
  })
}
