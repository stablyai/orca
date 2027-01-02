import type { ConnectionState } from '../../transport/connection/connection-state'
import type { StructuredAgentSessionHostSupport } from './agent-session/mobile-structured-agent-session-host-support'
import type { useMobileNativeChatActiveResolution } from './conversation/use-mobile-native-chat-active-resolution'
import type { useMobileNativeChatSessionLane } from './conversation/use-mobile-native-chat-session-lane'
import type { TerminalAskWait } from './input/prompts/mobile-native-chat-prompt-drafts'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { WorkerDockEntry } from '#shared/orchestration/dock/worker-dock'
import type { NativeChatSkillDiscoverySnapshot } from '#shared/native-chat/input/composer/native-chat-picker-items'
import type { AgentSessionRewindSurface } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import type { MobileNativeChatRewindUnavailable } from './transcript/message-actions/mobile-native-chat-rewind-context'
import type { NativeChatSendFollowUp } from '#shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { StructuredMobileSendAttachment } from './composer/delivery/use-mobile-structured-send-with-outcome'
import type { MobileSessionView } from '../../storage/session-view-preferences'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type {
  AskAnswerSelection,
  NativeChatAnswerSendHooks,
  NativeChatAnswerSource
} from '#shared/native-chat/input/questions/native-chat-ask-answer'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import type { MobileChatPermission } from './input/prompts/mobile-native-chat-permission'
import type { MobileWorkerApprovals } from './input/prompts/use-mobile-worker-approvals'
import type { MobileNativeChatCollapsedPrompt } from './input/prompts/MobileNativeChatPromptStrip'
import type { MobileChatQuestion } from './input/prompts/mobile-native-chat-question'
import type {
  NativeChatLiveTurnIndicator,
  NativeChatSettledTurns
} from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import type { NativeChatTurnJournal } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { NativeChatAwaitingInput } from '#shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { NativeChatResolvedPrompt } from '#shared/native-chat/input/questions/native-chat-resolution-receipt'
import type {
  MobileNativeChatSendIntent,
  MobileNativeChatSendOutcome
} from './composer/delivery/mobile-native-chat-send'
import type { MobileNativeChatCommandRefusalCauses } from './composer/delivery/use-mobile-native-chat-send-error'
import type { MobileStructuredQueuedMessageControls } from './input/queued-messages/use-mobile-structured-queued-message-controls'
import type { MobileStructuredThreadGoal } from './input/tasks/use-mobile-structured-thread-goal'
import type { MobileStructuredBackgroundTasks } from './input/tasks/use-mobile-structured-background-tasks'
import type { MobileStructuredInterruptedContinue } from './composer/delivery/use-mobile-structured-interrupted-continue'
import type { MobileNativeChatPendingMessage } from './transcript/sending/mobile-native-chat-pending-echo'
import type { useMobileNativeChatSession } from './conversation/use-mobile-native-chat-session'
import type { MobileNativeChatSessionOptionPickersProps } from './input/session-options/MobileNativeChatSessionOptionPickers'
import type { MobileStructuredMcpPanel } from './mcp/use-mobile-structured-mcp-panel'
import type { MobileStructuredAccountUsage } from './usage/use-mobile-structured-account-usage'
import type { MobileNativeChatVisualSource } from './visual/mobile-native-chat-visual-read'
import type { NativeChatContextUsageSummary } from '#shared/native-chat/native-chat-context-usage-summary'
import type { useMobileStructuredSessionCommands } from './composer/commands/use-mobile-structured-session-commands'
import type { MobileStreamedReply } from './transcript/ingestion/mobile-streamed-reply'
import type { MobileChatAttentionRead } from './status/use-mobile-chat-attention-read'
import type { MobileNativeChatUsageLimit } from './status/use-mobile-native-chat-usage-limit'

export type MobileNativeChatController = {
  sessionViewReady: boolean
  isTabChatView: (tabId: string) => boolean
  setTabView: (tabId: string, view: MobileSessionView) => void
  toggleTabChatView: (tabId: string) => void
  showNativeChat: boolean
  showNativeChatRef: MutableRefObject<boolean>
  nativeChatAgent: string | null
  nativeChatPreWorkAgent: string | null
  nativeChatSessionLive: boolean
  chatComposerScopeKey?: string | null
  reportQueuedEditError?: (message: string) => void
  chatDraftKey: string | null
  setChatComposerText: Dispatch<SetStateAction<string>>
  getChatComposerEditGeneration: () => number
  chatPending: MobileNativeChatPendingMessage[]
  withdrawChatSend: (id: string) => void
  chatImagePreviewsByMessageId: Record<string, string[]>
  nativeChatSession: ReturnType<typeof useMobileNativeChatSession>
  nativeChatStructured: boolean
  /** What showing this chat reads; null for a terminal chat, whose alerts carry no journal position. */
  nativeChatAttentionRead: MobileChatAttentionRead | null
  nativeChatVisualSource: MobileNativeChatVisualSource | null
  nativeChatItemSource: MobileNativeChatVisualSource | null
  /** The paired desktop's CI result lines setting; false until it reports one. */
  nativeChatShowsCiResultLines: boolean
  /** The paired desktop's changed-files setting; true until it answers. */
  nativeChatShowsTurnDiffs: boolean
  /** The paired desktop's choice to link bare `#123`; true until it answers. */
  nativeChatLinksBareGitHubReferences: boolean
  /** Working or waiting on the reader: keeps the turn clock running. */
  nativeChatTurnActive: boolean
  nativeChatAwaitingInput: NativeChatAwaitingInput | null
  nativeChatTurnIndicator: NativeChatLiveTurnIndicator | null
  nativeChatWorkingStartedAt: number | null
  nativeChatSettledTurns: NativeChatSettledTurns | null
  nativeChatTurnJournal: NativeChatTurnJournal | null
  /** Reply text past the session's messages and the turn journal, which hold still while it streams. */
  nativeChatStreamedReply: MobileStreamedReply | null
  nativeChatReceipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  nativeChatActionablePromptIds: readonly string[] | undefined
  nativeChatCommandRefusalCauses: MobileNativeChatCommandRefusalCauses
  nativeChatCanStop: boolean
  /** While the agent works on a host that queues: what a tap on Send does and whether holding it offers the other way; null otherwise. */
  nativeChatSendFollowUp: NativeChatSendFollowUp | null
  nativeChatStreamingText?: string
  nativeChatPermission: MobileChatPermission | null
  /** A coordinator chat's workers' open permission prompts, answered on their host. */
  nativeChatWorkerApprovals: MobileWorkerApprovals
  /** Its current workers, for the strip above the message box. */
  nativeChatWorkerDock: readonly WorkerDockEntry[]
  // A new prompt occurrence resets local card submission state only.
  nativeChatPromptKey: string | null
  /** Only a structured chat's journal question; a terminal chat's questions are asks. */
  nativeChatQuestion: MobileChatQuestion | null
  nativeChatQuestionAttachTo: { client: RpcClient; sessionId: string } | null
  // Keep dismissal above chat-view unmounts so toggling views cannot resurrect an answered ask.
  nativeChatAsk: AskPrompt | null
  nativeChatAskSendSource?: NativeChatAnswerSource
  nativeChatAskPending?: boolean
  nativeChatAskKey: string | null
  /** The live wait for this draft, if known. */
  nativeChatAskWait?: TerminalAskWait | null
  dismissNativeChatAsk: () => void
  handleNativeChatAnswerAsk: (
    prompt: AskPrompt,
    selections: AskAnswerSelection[],
    hooks?: NativeChatAnswerSendHooks
  ) => Promise<boolean>
  handleNativeChatCancelAsk: () => Promise<boolean>
  // Collapse writes nothing to the terminal and frees Send.
  collapseNativeChatAsk: () => void
  collapseNativeChatPrompt?: () => void
  nativeChatCollapsedPrompt: MobileNativeChatCollapsedPrompt | null
  handleNativeChatCancelPrompt?: (prompt?: {
    itemId: string
    expectedRevision: number
  }) => Promise<boolean>
  handleNativeChatRespondPermission: (text: string, words?: string) => Promise<boolean>
  handleNativeChatStop: () => void
  nativeChatQueued: MobileStructuredQueuedMessageControls
  nativeChatBackgroundTasks: MobileStructuredBackgroundTasks | null
  nativeChatContextUsage: NativeChatContextUsageSummary | null
  nativeChatInterruptedContinue: MobileStructuredInterruptedContinue | null
  nativeChatThreadGoal: MobileStructuredThreadGoal | null
  nativeChatMcpPanel: MobileStructuredMcpPanel | null
  nativeChatAccountUsage: MobileStructuredAccountUsage | null
  nativeChatRewind: AgentSessionRewindSurface | undefined
  nativeChatRewindUnavailable?: MobileNativeChatRewindUnavailable | null
  nativeChatFilePaths: string[]
  loadNativeChatFiles: (query: string) => void
  nativeChatSkills: NativeChatSkillDiscoverySnapshot
  loadNativeChatSkills: () => void
  /** A grouped structured answer names the prompt it was rendered for. */
  handleNativeChatQuestionAnswer?: (
    text: string,
    prompt?: MobileChatQuestion['prompt']
  ) => Promise<boolean>
  handleNativeChatSend: (text: string, images?: string[]) => Promise<boolean>
  // Preserve unknown outcomes to heal orphaned image pastes; share their deadline with text and retain the original pre-paste sentAt.
  handleNativeChatSendWithOutcome: (
    text: string,
    images?: string[],
    deadline?: number,
    attachments?: readonly StructuredMobileSendAttachment[],
    sentAt?: number,
    intent?: MobileNativeChatSendIntent
  ) => Promise<MobileNativeChatSendOutcome>
  // Read parked TUI launch text to clear one line per Ctrl+U before pasting images.
  readSeededLaunchDraft: () => string | null
  nativeChatSessionOptions: MobileNativeChatSessionOptionPickersProps | null
  nativeChatSessionCommands: ReturnType<typeof useMobileStructuredSessionCommands>
  nativeChatAcceptsImages: boolean
  /** A mid-turn send cancels the running turn first: the agent takes no message mid-turn. */
  nativeChatSteerInterrupts: boolean
  /** The structured chat's options read on whether its agent forks; absent until it answers. */
  nativeChatForkSupport?: AgentSessionOptionsResult['forkSupport']
  nativeChatUsageLimit: MobileNativeChatUsageLimit | null
  /** Rows whose failure no later successful turn resolved. */
  nativeChatUnresolvedFailureRows: ReadonlySet<string>
  nativeChatStartFailureId: string | null
  /** Suggested next message for an empty, idle composer; null when unavailable. */
  nativeChatPromptSuggestion: string | null
  nativeChatPickedTargetSelection?: StructuredAgentSessionTargetSelection
}

export type MobileNativeChatControllerArgs = Parameters<
  typeof useMobileNativeChatActiveResolution
>[0] & {
  botChat?: boolean
  itemLink?: Parameters<typeof useMobileNativeChatSessionLane>[0]['itemLink']
  client: RpcClient | null
  /** The route's paired host; differs from `client` only when a server executes the workspace. */
  pairedHostClient: RpcClient | null
  deviceTokenRef: MutableRefObject<string | null>
  nativeChatInputLeaseReady: boolean
  /** Live socket state; the lease collapses on disconnect but one render later. */
  connState: ConnectionState
  agentSessionHostSupport?: StructuredAgentSessionHostSupport | null
  hostCapabilities?: readonly string[] | null
  hostAppVersion?: string | null
  clientAppVersion?: string | null
  onSendError: Parameters<typeof useMobileNativeChatSessionLane>[0]['onSendError']
  // Any accepted chat write clears the held failure banner, including answers and permission replies.
  onQueuedEditNotice?: (message: string) => void
  onSendResolved: () => void
}
