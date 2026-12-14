// Which side began a linked chat's latest turn: its conversation, or someone in Orca.
import type { ExternalConversationTurnSource } from '../../shared/connectors/external-conversation-link'
import type { AgentPaneWorkspace } from '../agent-hooks/observations/agent-transition-detector'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { conversationOwnsTurn } from './external-conversation-chat-turns'
import { opensConversationReport } from './external-conversation-turn-opener'
import { readLinks, type ExternalConversationLinkStore } from './external-conversation-links'
import { syncBotThreadLinkAgent, writeLinkFact } from './external-conversation-link-writes'
import type { ConversationKey } from './external-conversation-types'

type LastTurnDeps = { store: ExternalConversationLinkStore; onLinked?: () => void }

/** The row names the thread only when the thread began the latest turn, as Slack hears it. */
export function recordLastTurn(
  deps: LastTurnDeps,
  key: ConversationKey,
  lastTurn: ExternalConversationTurnSource,
  workspace: AgentPaneWorkspace
): void {
  if (writeLinkFact(deps.store, key, { lastTurn }, workspace)) {
    deps.onLinked?.()
  }
}

export function recordDeliveredTurn(
  deps: LastTurnDeps,
  key: ConversationKey,
  chat: { worktreeId: string; sessionId: string },
  provider: string | undefined
): void {
  const workspace = { worktreeId: chat.worktreeId, sshHostId: null }
  const turn = writeLinkFact(deps.store, key, { lastTurn: 'conversation' }, workspace)
  const agent = syncBotThreadLinkAgent(deps.store, chat.sessionId, provider)
  if (turn || agent) {
    deps.onLinked?.()
  }
}

/**
 * A message a chat took, as its host admitted it: the turn it opens is its conversation's when the
 * message is a delivery or mail finishing its ask, else Orca's (typed, other mail, an automation). One
 * joining a running turn only ever makes it the conversation's. Recovery sends are not triggers.
 * Returns whether this session is linked.
 */
export function recordAdmittedTurn(
  deps: LastTurnDeps,
  { sessionId, workspaceId, body, joinsRunningTurn }: AdmittedMessage
): boolean {
  const workspace = { worktreeId: workspaceId, sshHostId: null }
  const link = readLinks(deps.store, workspace).find((entry) => entry.sessionId === sessionId)
  if (!link) {
    return false
  }
  const owned = conversationOwnsTurn(link, {
    delivered: () => body.origin === 'connector',
    reported: () => opensConversationReport(body, link)
  })
  if (owned || !joinsRunningTurn) {
    recordLastTurn(deps, link, owned ? 'conversation' : 'orca', workspace)
  }
  return true
}
