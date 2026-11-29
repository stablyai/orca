// What ChatTurns reads and tells: the chat's status rows, its links and turn records, and the
// conversation it emits turn events to.
import type { PendingPrompt } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorTurnOrigin } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorWorkLink } from '../../shared/connector-work-link-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { OwnRows } from './external-conversation-delivery-custody'
import type { LinkedConversation } from './external-conversation-links'
import type { ConversationWorkersDeps } from './external-conversation-workers'
import type { LeaveLines } from './external-conversation-leave-lines'
import type { ChatTurnReplies, SlackMirrorTurn } from './external-conversation-turn-ends'

export type ChatTurnsDeps = ConversationWorkersDeps &
  ChatTurnReplies &
  ChatTurnOrigins & {
    readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
    pendingPrompt: (link: ExternalConversationLink) => PendingPrompt | null
    /** Whether a delivery was sent to the chat and its turn hasn't ended. */
    chatTurnDelivered: (sessionId: string) => boolean
    /** The delivery a chat turn that began at `turnAt` answers; taken once. */
    chatTurnDelivery: (sessionId: string, turnAt: number) => string | undefined
    /** Whether a delivery the chat took waits for a turn to name it. */
    chatTurnWaiting: (sessionId: string) => boolean
    /** Whether reports from workers its conversation's turns started opened the chat's running turn. */
    runningTurnReported: (sessionId: string) => boolean
    /** Read once per ended turn of a bot conversation. */
    workLinks: (link: ExternalConversationLink) => Promise<ConnectorWorkLink[]>
    /** The ended Orca-typed turn's owner posts to its Slack thread (taken once), else null. */
    mirrorTurn?: (sessionId: string) => SlackMirrorTurn | null
    /** Whom a chat's conversation acts for, as Orca recorded it (ConnectorActsFor). */
    actsForOf?: (sessionId: string) => string | undefined
    /** Whether the cloud routes or masks a prompt by who raised it (prompts.audience). Without
     *  it a prompt of a turn its conversation didn't ask for goes nowhere, as before. */
    promptsAudience: () => boolean
    /** The message that opened the chat's running turn; null when none runs. Read once per shown
     *  prompt, and per watch for a link that kept an adopted turn. */
    turnOpener: (sessionId: string) => AgentJournalRenderItem | null
    /** Keeps (or, with undefined, clears) the adopted turn's opener on the link. */
    turnStartedAt?: (sessionId: string) => number | null
    keepAdoptedTurn: (
      linked: LinkedConversation,
      opener: ExternalConversationLink['adoptedTurn']
    ) => void
    /** A chat's turn ended, heard or not. */
    turnEnded?: (paneKey: string) => void
    /** The "I've left this thread" lines a turn's end owes its thread. */
    leaveLines?: Pick<LeaveLines, 'owed' | 'post' | 'ending' | 'afterTurnEnd'>
  }

/** Whom an owed end's own rows say it answered: the deliveries they name (by id, and by the
 *  journal messages they answered), and whether one names its conversation. Null when they can't
 *  say. */
export type OwnDeliveries = (NonNullable<OwnRows> & { answered: boolean }) | null

/** Settles an owed end once its rows are read: its origin, and whether the owed send's delivery
 *  went back to the turn it opens. */
export type OwedTurnEndSettle = (own: OwnDeliveries) => {
  origin: ConnectorTurnOrigin
  returned: boolean
}

/** Which side each ended chat turn was (ChatDeliveries), as the host passes it on. */
export type ChatTurnOrigins = {
  /** Read once per ended turn. */
  chatTurnOrigin: (sessionId: string, turnAt: number | null) => ConnectorTurnOrigin
  /** Read once, in its end's tick, for an end told with a send owed behind it; settled once its
   *  rows are read. */
  chatTurnOwedEnd: (sessionId: string, turnAt: number | null) => OwedTurnEndSettle
  /** Settled once the chat's owed ends have read their rows: a later end reads its origin then. */
  chatTurnSettling: (sessionId: string) => Promise<void> | undefined
}
