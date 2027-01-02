import type { SlackNotice } from './external-conversation-reply-recovery'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { PendingPrompt } from '#shared/agent-status/contracts/agent-pending-prompt'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type {
  ConnectorActsFor,
  ConnectorEvent,
  ConnectorFailure,
  ConnectorPrompt,
  ConnectorTurnOrigin
} from '#shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import type { ConnectorWorkLink } from '#shared/connectors/connector-work-link-contract'
import type { StructuredAgentSessionPromptStanding } from '../native-chat/agent-session-wire/observations/structured-agent-session-prompt-standing'
import type { PendingPromptsRead } from './external-conversation-answered-prompts'
import type { ChatNews } from './external-conversation-chat'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import type { ConversationReplyFill } from './external-conversation-reply-fill'
import type { SnapshotEntryTrace } from './external-conversation-snapshot-prompts'
import type { ActivityEvent, ConversationTurnActivity } from './external-conversation-turn-activity'
import type { ConversationPane } from './external-conversation-types'
import type { ConversationWorkersDeps, WorkersSnapshot } from './external-conversation-workers'
import type { SlackMirrorTurn } from './slack-mirror'

export type ConversationEvent =
  // actsFor: whom the linked chat acts for, once Orca recorded it.
  | (ConversationPane & {
      kind: 'linked'
      agent: ExternalConversationLink['agent']
      actsFor?: ConnectorActsFor
    })
  // The linked chat was deleted, so its thread is free.
  | (ConversationPane & { kind: 'unlinked'; account?: string })
  // answered: the agent worked past this prompt, so someone answered it in Orca.
  // closed: closed without a button answer (typed message, Skip, /clear, or superseded).
  | (ConversationPane & {
      kind: 'prompt'
      prompt: ConnectorPrompt
      answered?: true
      closed?: true
      /** Closed because someone replied in this conversation. */
      answeredHere?: true
      answeredWith?: string
    })
  // deliveryId: the delivery the turn answers, when exactly one started it.
  // adopted: of a turn its conversation didn't ask for, shown for its prompt.
  | (ConversationPane & { kind: 'turn-started'; at: number; deliveryId?: string; adopted?: true })
  | (ConversationPane & {
      kind: 'turn-ended'
      /** The ended turn's turn-started `at`; null when its start predates this watch. The cloud ends
       *  its open turn when that is no newer, so a restart's end can name this start as a fence. */
      turnId: number | null
      /** Host verdict; null means none was recorded. */
      stopReason: AgentTurnOutcome | null
      lastAssistantMessage?: string
      at: number
      /** Whether a connector delivery or someone in Orca asked for the turn. */
      origin?: ConnectorTurnOrigin
      /** Why a failed turn failed. */
      failure?: ConnectorFailure
      /** Pull requests the conversation's bot work opened. */
      links?: ConnectorWorkLink[]
      /** An Orca-typed turn whose owner's words posted to the Slack thread: its reply posts too. */
      mirror?: true
      /** The thread's turn state only: its answer goes through the reply outbox. */
      stateOnly?: true
      /** Paused at a usage limit with a known reset: an automatic continue picks it up then. */
      resumes?: true
      /** Paused at a usage limit, its requests answered by an automatic continue; never sent. */
      paused?: true
      /** Of a turn its conversation didn't ask for, shown for its prompt. */
      adopted?: true
    } & Pick<Extract<ConnectorEvent, { kind: 'turn-ended' }>, 'turnFor' | 'answerDeliveryId'>)
  // Whether orchestration workers or Claude background tasks the chat started still run, told on each change.
  | (ConversationPane &
      NonNullable<WorkersSnapshot['workers']> & { kind: 'workers'; running: boolean })
  // What a heard turn is doing now (the tool it is inside), a few seconds apart at most.
  | ActivityEvent

export type ConversationSnapshot = {
  kind: 'snapshot'
  conversations: (ConversationPane & {
    agent: ExternalConversationLink['agent']
    working: boolean
    prompt: ConnectorPrompt | null
    /** The pane's latest turn, as its turn events name it; null before any. */
    turnId: number | null
    /** When the conversation last showed activity: its link, or its agent's latest status report. */
    activeAt: number
    /** Why the entry reads as it does, for the snapshot's trace and for a watch that must not see a
     *  turn heard only for its prompt (`heard: 'none'`); never sent. */
    trace?: SnapshotEntryTrace
  } & WorkersSnapshot)[]
}

export type ConversationWatchListener = (event: ConversationSnapshot | ConversationEvent) => void

export type ConversationEventsDeps = {
  store: ExternalConversationLinkStore
  /** Live provider of a linked session; absent falls back to `link.agent`. */
  agentOf?: (sessionId: string) => string | undefined
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  onAgentPaneChange: (listener: (change: AgentPaneChange) => void) => () => void
  pendingPrompt: (link: ExternalConversationLink) => PendingPrompt | null
  /** The chat's pending prompts, `pendingPrompt`'s first. */
  pendingPrompts: PendingPromptsRead
  /** The open non-blocking question's id, when one awaits an answer; null when none does. */
  openAsyncQuestionId: (sessionId: string) => string | null
  /** A shown prompt's standing in the chat's journal; `unknown` when the chat can't tell now. */
  promptStanding: (
    link: ExternalConversationLink,
    promptId: string,
    cursor?: AgentJournalCursor
  ) => StructuredAgentSessionPromptStanding
  /** Whether the prompt is told again on its own, once the chat's agent is back. */
  willAskAgain?: (link: ExternalConversationLink, promptId: string) => boolean
  promptCursor?: (link: ExternalConversationLink, id: string) => AgentJournalCursor | undefined
  /** Native chats' prompts and turn ends; returns the release. */
  onChatNews: (
    listener: (news: ChatNews) => void,
    onPlan: (sessionId: string, revision: string) => void
  ) => () => void
  onWatchDisposed?: () => void
  /** Read once per ended chat turn. */
  chatTurnOrigin: (sessionId: string, turnAt: number | null) => ConnectorTurnOrigin
  /** Whether a delivery was sent to the chat (or its running turn claims some) and it hasn't ended. */
  chatTurnDelivered: (sessionId: string) => boolean
  /** The delivery a chat turn that began at `turnAt` answers; taken once. */
  chatTurnDelivery: (sessionId: string, turnAt: number) => string | undefined
  /** Whether a delivery the chat took waits for a turn to name it. */
  chatTurnWaiting: (sessionId: string) => boolean
  /** Whether reports from workers its conversation's turns started opened the chat's running turn. */
  runningTurnReported: (sessionId: string) => boolean
  /** The pull requests a bot conversation's work opened, read once per ended turn. */
  workLinks: (link: ExternalConversationLink) => Promise<ConnectorWorkLink[]>
  workerActivities: ConversationWorkersDeps['workerActivities']
  /** Whether the cloud routes a bot's prompts by who raised them (prompts.audience). */
  promptsAudience: () => boolean
  /** The ended turn's owner posts to its Slack thread, taken once; null when none posted. */
  mirrorTurn?: (sessionId: string, continued?: string[]) => SlackMirrorTurn | null
  /** Whom a chat's conversation acts for, as Orca recorded it. */
  actsForOf?: (sessionId: string) => ConnectorActsFor | undefined
  slackNotice?: SlackNotice
  replyFill?: () => ConversationReplyFill | null
  enqueueLocalTurnReply?: (
    event: Extract<ConversationEvent, { kind: 'turn-ended' }>,
    mode?: 'watched' | 'unwatched'
  ) => boolean | Promise<boolean>
  /** The message that opened the chat's running turn; null when none runs. */
  turnOpener: (sessionId: string) => AgentJournalRenderItem | null
  /** Whether the running turn's own record names `turnOpener`; absent or false when unproven. */
  turnNamesOpener?: (sessionId: string) => boolean
  /** Whether the chat's only work is a `/compact`, from its send on. */
  runsCommand?: (sessionId: string) => boolean
  /** The turn-opening message behind an open async question, kept once its turn ends. */
  asyncQuestionOpener: (sessionId: string) => AgentJournalRenderItem | null
  turnCommand?: ConstructorParameters<typeof ConversationTurnActivity>[0]['turnCommand']
  planWrite?: ConstructorParameters<typeof ConversationTurnActivity>[0]['planWrite']
  turnPlan?: ConstructorParameters<typeof ConversationTurnActivity>[0]['turnPlan']
  turnStartedAt?: (sessionId: string) => number | null
  resolvedPrompt?: (
    sessionId: string,
    itemId: string
  ) => AgentJournalRenderItem | null | Promise<AgentJournalRenderItem | null>
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  now: () => number
  /** A Slack chat's turn end finished settling. */
  turnEndSettled?: (externalId: string) => void
}
