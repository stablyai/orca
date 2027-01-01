// Which side began a linked chat's latest turn: its conversation, or someone in Orca.
import { isNativeChatAgent } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import type {
  ExternalConversationLink,
  ExternalConversationTurnSource
} from '#shared/connectors/external-conversation-link'
import type { AgentPaneWorkspace } from '../agent-hooks/observations/agent-transition-detector'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { ConversationChat } from './external-conversation-chat'
import { conversationOwnsTurn } from './external-conversation-turn-state'
import { opensConversationReport } from './external-conversation-turn-opener'
import { readLinks, type ExternalConversationLinkStore } from './external-conversation-links'
import { writeLinkFact } from './external-conversation-link-writes'
import type { ConversationKey } from './external-conversation-types'

type LastTurnDeps = {
  store: ExternalConversationLinkStore
  onLinked: () => void
  chatHost: () => ConversationChat | null
}

/** The row names the thread only when the thread began the latest turn, as Slack hears it. */
export function recordLastTurn(
  deps: LastTurnDeps,
  key: ConversationKey,
  lastTurn: ExternalConversationTurnSource,
  workspace: AgentPaneWorkspace
): void {
  if (writeLinkFact(deps.store, key, { lastTurn }, workspace)) {
    deps.onLinked()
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
  { sessionId, workspaceId, clientMessageId, body, joinsRunningTurn }: AdmittedMessage,
  signal?: AbortSignal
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
  // A `/compact` is nobody's turn: what the row names stays.
  if (!(body.kind === 'message' && body.command) && (owned || !joinsRunningTurn)) {
    recordLastTurn(deps, link, owned ? 'conversation' : 'orca', workspace)
  }
  syncAdmittedBotSwitch(deps, link, workspace, sessionId, clientMessageId, body, signal)
  return true
}

/** Syncs a committed bot-driven thread switch from durable link and journal facts so it survives restarts. */
function syncAdmittedBotSwitch(
  deps: LastTurnDeps,
  link: ExternalConversationLink,
  workspace: AgentPaneWorkspace,
  sessionId: string,
  clientMessageId: string,
  body: AdmittedMessage['body'],
  signal?: AbortSignal
): void {
  const pending = link.pendingAgentSwitch
  if (body.origin !== 'connector' || link.bot?.kind !== 'bot' || !pending) {
    return
  }
  const chat = deps.chatHost()
  const record = chat?.deps.store.getRecord?.(sessionId)
  const fence = record?.providerSwitchedAtFence
  if (
    !chat ||
    !record ||
    fence === undefined ||
    fence === link.agentSwitchFence ||
    fence === pending.baseFence ||
    record.provider !== pending.agent ||
    !isNativeChatAgent(record.provider)
  ) {
    return
  }
  const { provider } = record
  void chat
    .journalReads(sessionId)
    .then((reads) => reads.submission(clientMessageId))
    .then((submission) => {
      if (
        signal?.aborted ||
        chat.deps.store.getRecord?.(sessionId)?.providerSwitchedAtFence !== fence ||
        submission?.targetSelection?.agent !== provider
      ) {
        return
      }
      if (
        writeLinkFact(
          deps.store,
          link,
          { agent: provider, agentSwitchFence: fence, pendingAgentSwitch: undefined },
          workspace
        )
      ) {
        deps.onLinked()
      }
    })
    .catch(() => undefined)
}
