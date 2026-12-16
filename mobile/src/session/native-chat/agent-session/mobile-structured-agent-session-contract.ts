import type { StructuredAgentSubagentRoster } from '../../../../../src/shared/agent-session/view/structured-agent-session-subagent-roster'
import type { MobileComposerWriter } from '../composer/drafts/mobile-native-chat-draft-store'
import type { MobileSessionItemLink } from '../../mobile-session-item-target'
import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import type { NativeChatSendFollowUp } from '#shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentSessionChangeSurface } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type {
  MobileHarnessSwitchUnavailableReason,
  StructuredAgentSessionHostSupport
} from './mobile-structured-agent-session-host-support'
import type {
  MobileNativeChatSendIntent,
  MobileNativeChatSendOutcome
} from '../composer/delivery/mobile-native-chat-send'
import type { MobileNativeChatVisualSource } from '../visual/mobile-native-chat-visual-read'
import type { MobileChatPermission } from '../input/prompts/mobile-native-chat-permission'
import type { MobileChatQuestion } from '../input/prompts/mobile-native-chat-question'
import type { MobileNativeChatSession } from '../conversation/use-mobile-native-chat-session'
import type { NativeChatLiveTurnIndicator } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import type { NativeChatResolvedPrompt } from '#shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { useMobileStructuredAgentOptions } from '../input/session-options/use-mobile-structured-agent-options'
import type { useMobileStructuredAgentTurnTiming } from '../transcript/ingestion/use-mobile-structured-agent-turn-timing'
import type { StructuredMobileSendAttachment } from '../composer/delivery/use-mobile-structured-send-with-outcome'
import type {
  AgentJournalSkillRef,
  AgentJournalSnapshot,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type {
  MobileNativeChatCommandRefusalCauses,
  MobileNativeChatSendErrorReporter
} from '../composer/delivery/use-mobile-native-chat-send-error'
import type { MobileStructuredQueuedMessageControls } from '../input/queued-messages/use-mobile-structured-queued-message-controls'
import type { MobileStructuredBackgroundTasks } from '../input/tasks/use-mobile-structured-background-tasks'
import type { NativeChatContextUsageSummary } from '#shared/native-chat/native-chat-context-usage-summary'
import type { MobileStructuredInterruptedContinue } from '../composer/delivery/use-mobile-structured-interrupted-continue'
import type { MobileStructuredThreadGoal } from '../input/tasks/use-mobile-structured-thread-goal'
import type { MobileStructuredSends } from '../composer/delivery/use-mobile-structured-sends'
import type { AgentSessionRewindSurface } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import type { MobileNativeChatRewindUnavailable } from '../transcript/message-actions/mobile-native-chat-rewind-context'
import type { MobileNativeChatUsageLimit } from '../status/use-mobile-native-chat-usage-limit'
import type { MobileStructuredMcpPanel } from '../mcp/use-mobile-structured-mcp-panel'
import type { MobileStructuredAccountUsage } from '../usage/use-mobile-structured-account-usage'
import type { MobileChatAttentionRead } from '../status/use-mobile-chat-attention-read'
import type { MobileStructuredAsyncQuestionSkip } from './use-mobile-structured-async-questions'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'

type HarnessSwitchOptions = Readonly<Record<string, string>>
export type MobileStructuredHarnessSwitch = {
  activeAgent: string | null
  pendingSwitch: {
    agent: string
    model?: string
    effort?: string
    ultracode?: string
    fastMode?: string
    serviceTier?: string
    modelLabel?: string
    /** Set when the bot's agent was changed outside this chat, e.g. 'cli'. */
    changedVia?: AgentSessionChangeSurface
  } | null
  queuedSwitchAgent: string | null
  selectedAgent: string | null
  switching: boolean
  targetSelection?: StructuredAgentSessionTargetSelection
  pickedTargetSelection?: StructuredAgentSessionTargetSelection
  targetModelLabel?: string
  /** Label the pick or host stage carried; unset when targetModelLabel is a fallback. */
  pickedModelLabel?: string
  unavailableReason: MobileHarnessSwitchUnavailableReason | null
  switchTo: (a: string, o?: HarnessSwitchOptions, m?: string, p?: string) => Promise<boolean>
  cancelSwitch: () => Promise<boolean>
}

export type StructuredMobileSession = Omit<
  ReturnType<typeof useMobileStructuredAgentOptions>,
  'contextUsageSupport' | 'accountUsageReported'
> &
  ReturnType<typeof useMobileStructuredAgentTurnTiming> & {
    /** `epoch` is the journal generation this chat reads; a new one is a different transcript. */
    journal: Pick<AgentJournalSnapshot, 'items' | 'submissions'> & { epoch: string | null }
    /** The composer ring's readout; null until the session reports usage. */
    contextUsage: NativeChatContextUsageSummary | null
    submissions: readonly AgentJournalSubmission[]
    session: MobileNativeChatSession
    attentionRead: MobileChatAttentionRead | null
    asyncQuestionSourceScope: string
    asyncQuestionSkip: MobileStructuredAsyncQuestionSkip | null
    isWorking: boolean
    /** Desktop's Stop rule: a running turn, or conversation Stop while working or sending. */
    canStop: boolean
    /** While the agent works on a host that queues: what a tap on Send does and whether holding it offers the other way; null otherwise. */
    sendFollowUp: NativeChatSendFollowUp | null
    turnId: string | null
    turnIndicator: NativeChatLiveTurnIndicator
    sendWithOutcome: (
      text: string,
      images?: string[],
      deadline?: number,
      attachments?: readonly StructuredMobileSendAttachment[],
      skills?: readonly AgentJournalSkillRef[],
      intent?: MobileNativeChatSendIntent
    ) => Promise<MobileNativeChatSendOutcome>
    holdUnconfirmed: MobileStructuredSends['holdUnconfirmed']
    cancel: () => void
    receipts: ReadonlyMap<string, NativeChatResolvedPrompt>
    /** Undefined from a host too old to say. */
    actionablePromptIds: readonly string[] | undefined
    permission: MobileChatPermission | null
    question: MobileChatQuestion | null
    respondPermission: (optionId: string, words?: string) => Promise<boolean>
    respondQuestion: (answer: string, prompt?: MobileChatQuestion['prompt']) => Promise<boolean>
    cancelPrompt: (prompt?: { itemId: string; expectedRevision: number }) => Promise<boolean>
    queued: MobileStructuredQueuedMessageControls
    commandRefusalCauses: MobileNativeChatCommandRefusalCauses
    backgroundTasks: MobileStructuredBackgroundTasks
    interruptedContinue: MobileStructuredInterruptedContinue
    /** Null unless the host reports goals for this chat. */
    threadGoal: MobileStructuredThreadGoal | null
    /** Null unless the host manages this agent's MCP servers. */
    mcpPanel: MobileStructuredMcpPanel | null
    accountUsage: MobileStructuredAccountUsage | null
    /** "Rewind to here" for the chat's own turn openers; absent where the chat cannot rewind. */
    rewind: AgentSessionRewindSurface | undefined
    /** Why Rewind is unavailable when `rewind` is absent (legacy Codex history, old host, unsupported, connecting). */
    rewindUnavailable: MobileNativeChatRewindUnavailable | null
    visualSource: MobileNativeChatVisualSource | null
    imagePreviewsByMessageId: Record<string, string[]>
    usageLimit: MobileNativeChatUsageLimit | null
    /** Rows whose failure no later successful turn resolved. */
    unresolvedFailureRows: ReadonlySet<string>
    /** The failed start the composer says until the agent runs again. */
    startFailureId: string | null
    /** The agent's suggested next message for an empty, idle composer; null when unavailable. */
    promptSuggestion: string | null
    /** Raw projected rows by subagent id, for the subagent sheet; empty on an older host. */
    subagentRows: ReadonlyMap<string, readonly NativeChatMessage[]>
    /** The host's retained names for children named before the loaded window. */
    subagentRoster?: StructuredAgentSubagentRoster
    preWorkAgent: string | null
    harnessSwitch: MobileStructuredHarnessSwitch
  }

export type MobileStructuredAgentSessionArgs = {
  botChat?: boolean
  itemLink?: MobileSessionItemLink
  client: RpcClient | null
  /** The paired host the route opened: its query cache holds the chat's last model lists. */
  hostId?: string
  /** The route's paired host owns follow-up behavior even when another host executes the chat. */
  pairedHostClient: RpcClient | null
  sessionId: string | null
  /** Host/workspace scope used to keep same provider ids isolated. */
  sourceIdentity?: string
  enabled: boolean
  /** Live transport only; gates the connection-scoped hold, and whether child rows may read live. */
  connected: boolean
  /** The chat draws each subagent's own transcript, so it reads every agent's rows; Bots readers don't. */
  subagentRows?: boolean
  /** Capability facts from the shared runtime status probe; null follows the legacy wire. */
  hostSupport: StructuredAgentSessionHostSupport | null
  hostAppVersion?: string | null
  clientAppVersion?: string | null
  agent: string | null
  /** What the session reported for its `/` menu; undefined until read or on an older host. */
  onCommandsChanged?: () => void
  sessionCommands?: readonly AgentSessionSlashCommand[]
  composerScopeKey?: string | null
  appendComposerText?: MobileComposerWriter
  onQueuedEditNotice?: (message: string) => void
  onSendError: MobileNativeChatSendErrorReporter
  // Accepted queued actions retire the route’s failure banner.
  onActionResolved?: () => void
  /** This surface shows next-message prompt suggestions in its composer. */
  showsPromptSuggestions?: boolean
}
