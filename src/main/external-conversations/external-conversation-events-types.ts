import type { AgentJournalCursor } from '../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { PendingPrompt } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type { ConnectorWorkLink } from '../../shared/connector-work-link-contract'
import type {
  ConnectorActsFor,
  ConnectorEvent,
  ConnectorFailure,
  ConnectorPrompt,
  ConnectorTurnOrigin
} from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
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
  | (ConversationPane & {
      kind: 'linked'
      agent: ExternalConversationLink['agent']
      actsFor?: ConnectorActsFor
    })
  | (ConversationPane & { kind: 'unlinked' })
  | (ConversationPane & {
      kind: 'prompt'
      prompt: ConnectorPrompt
      answered?: true
      closed?: true
      answeredWith?: string
    })
  | (ConversationPane & { kind: 'turn-started'; at: number; deliveryId?: string; adopted?: true })
  | (ConversationPane & {
      kind: 'turn-ended'
      turnId: number | null
      stopReason: AgentTurnOutcome | null
      lastAssistantMessage?: string
      at: number
      origin?: ConnectorTurnOrigin
      failure?: ConnectorFailure
      links?: ConnectorWorkLink[]
      mirror?: true
      stateOnly?: true
      resumes?: true
      adopted?: true
    } & Pick<Extract<ConnectorEvent, { kind: 'turn-ended' }>, 'turnFor' | 'answerDeliveryId'>)
  | (ConversationPane &
      NonNullable<WorkersSnapshot['workers']> & { kind: 'workers'; running: boolean })
  | ActivityEvent

export type ConversationSnapshot = {
  kind: 'snapshot'
  conversations: (ConversationPane & {
    agent: ExternalConversationLink['agent']
    working: boolean
    prompt: ConnectorPrompt | null
    turnId: number | null
    activeAt: number
    trace?: SnapshotEntryTrace
  } & WorkersSnapshot)[]
}

export type ConversationWatchListener = (event: ConversationSnapshot | ConversationEvent) => void

export type ConversationEventsDeps = {
  store: ExternalConversationLinkStore
  agentOf?: (sessionId: string) => string | undefined
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  onAgentPaneChange: (listener: (change: AgentPaneChange) => void) => () => void
  pendingPrompt: (link: ExternalConversationLink) => PendingPrompt | null
  pendingPrompts: PendingPromptsRead
  openAsyncQuestionId: (sessionId: string) => string | null
  asyncQuestionOpener?: (sessionId: string) => AgentJournalRenderItem | null
  promptStanding: (
    link: ExternalConversationLink,
    promptId: string,
    cursor?: AgentJournalCursor
  ) => StructuredAgentSessionPromptStanding
  promptCursor?: (link: ExternalConversationLink, id: string) => AgentJournalCursor | undefined
  onChatNews: (listener: (news: ChatNews) => void) => () => void
  onWatchDisposed?: () => void
  chatTurnOrigin: (sessionId: string, turnAt: number | null) => ConnectorTurnOrigin
  chatTurnDelivered: (sessionId: string) => boolean
  chatTurnDelivery: (sessionId: string, turnAt: number) => string | undefined
  chatTurnWaiting: (sessionId: string) => boolean
  runningTurnReported: (sessionId: string) => boolean
  workLinks: (link: ExternalConversationLink) => Promise<ConnectorWorkLink[]>
  workerActivities: ConversationWorkersDeps['workerActivities']
  promptsAudience: () => boolean
  cloudReceivesPrompt?: (prompt: ConnectorPrompt) => boolean
  mirrorTurn?: (sessionId: string) => SlackMirrorTurn | null
  actsForOf?: (sessionId: string) => ConnectorActsFor | undefined
  replyFill?: () => ConversationReplyFill | null
  turnOpener: (sessionId: string) => AgentJournalRenderItem | null
  turnPlan?: ConstructorParameters<typeof ConversationTurnActivity>[0]['turnPlan']
  turnStartedAt?: (sessionId: string) => number | null
  resolvedPrompt?: (
    sessionId: string,
    itemId: string
  ) => AgentJournalRenderItem | null | Promise<AgentJournalRenderItem | null>
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  now: () => number
}
