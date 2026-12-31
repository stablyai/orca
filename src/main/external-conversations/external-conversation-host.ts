import type { SlackNotice } from './external-conversation-reply-recovery'
import type { ConversationReplyFill } from './external-conversation-reply-fill'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { ConnectorActsFor } from '#shared/connectors/connector-cloud-contract'
import type { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import type { ConversationPlaceNamer } from './external-conversation-place'
import type { SlackMirror } from './slack-mirror'
// What the conversation seam reaches on the host it runs for, and the host's clock.
import type { ConversationBots } from './external-conversation-bots'
import type { AskerImages } from './connector-asker-images'
import type { ConversationChat, ConversationChatHost } from './external-conversation-chat'
import type { ConversationEvent, ConversationEventsDeps } from './external-conversation-events'
import type { ConversationKey } from './external-conversation-types'
import type { ConversationWorkersHost } from './external-conversation-workers'

export type UnlinkedConversation = {
  source: ConversationKey['source']
  externalId: string
  botId?: string
}

export type ExternalConversationHost = {
  /** Absent where chats are never linked. */
  chat?: ConversationChatHost
  /** Absent where bots never run. */
  bots?: ConversationBots
  /** Absent where chats start no orchestration workers. */
  workers?: ConversationWorkersHost
  /** A local bridge watches with it (asLocalBridge): it routes or masks prompts by who raised them. */
  localBridge?: true
  /** The Orca account whose cloud watches and delivers. */
  account?: string
}

// Pending finishes must not keep the process alive.
export const HOST_CLOCK: Pick<ConversationEventsDeps, 'setTimer' | 'now'> = {
  setTimer: (run, delayMs) => {
    const timer = setTimeout(run, delayMs)
    timer.unref?.()
    return { cancel: () => clearTimeout(timer) }
  },
  now: Date.now
}

export type ExternalConversationSeamDeps = {
  store: ExternalConversationLinkStore
  /** Re-enabling must not settle this process's running deliveries as abandoned leftovers. */
  receipts: DeliveryReceipts
  onWorkspaceRemoved: (listener: (worktreeId: string) => void) => () => void
  /** The hook store's newest row for a pane. */
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  /** The transition detector's pane changes; returns the release. */
  onAgentPaneChange: (listener: (change: AgentPaneChange) => void) => () => void
  /** A conversation was linked to a chat, e.g. so a bot's Activity shows the thread. */
  onLinked: () => void
  /** A conversation link was removed, reassigned, or its chat was deleted. */
  onUnlinked: (dropped: UnlinkedConversation) => void
  /** Reads the native-chat host so admitted connector switches sync durably across restarts. */
  chatHost: () => ConversationChat | null
  /** Resolves a conversation's place name asynchronously (Slack/Discord channels, Feishu/Lark groups & DMs). */
  namePlace: ConversationPlaceNamer
  /** The images a bot's request carries, fetched so its turn sees them. */
  askerImages: AskerImages
  /** Whom a bot chat acts for, as its cloud thread keeps it; undefined while Orca hasn't recorded it. */
  actsForOf: (sessionId: string) => ConnectorActsFor | undefined
  freesGoneChats: () => boolean
  /** Whether the cloud routes a bot's prompts by who raised them, so it may see prompts of turns
   *  its conversation didn't ask for; false, it sees none of those. */
  promptsAudience: () => boolean
  slackNotice?: SlackNotice
  flushSlackHolds?: () => void
  /** Fills the reply outbox rows an ended turn answered; null while no journal is open. */
  replyFill: () => ConversationReplyFill | null
  /** Persists a desktop owned turn-end reply into the shared outbox; true when the outbox owns it. */
  enqueueLocalTurnReply: (
    event: Extract<ConversationEvent, { kind: 'turn-ended' }>,
    mode?: 'watched' | 'unwatched'
  ) => boolean | Promise<boolean>
  /** Chat host followed for desktop turn ends even when no connector watcher is attached. */
  unwatchedChatHost: ConversationChatHost
  /** A delivery was admitted to this chat through the reply outbox. */
  replyAdmitted: (sessionId: string) => void
  slackMirror: () => SlackMirror | null
  /** The reply outbox took an answer of Orca's own: wakes whoever posts it. */
  repliesFilled: () => void
  /** Saves pending store writes to disk; one that fails is tried again by the store. */
  flush: () => Promise<void>
  /** A watch began, after its snapshot: turn ends held while none watched (the Slack mirror's
   *  among them) are told now. */
  watched: () => void
  /** A Slack chat's turn end finished settling. */
  onTurnEndSettled: (externalId: string) => void
}
