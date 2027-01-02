import type { WorkerDockEntry } from '../../../../src/shared/orchestration/dock/worker-dock'
import type { StructuredAgentSessionTargetSelection } from '../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { MobileSessionItemNavigation } from '../mobile-session-item-target'
import type { NativeChatSkillDiscoverySnapshot } from '../../../../src/shared/native-chat/input/composer/native-chat-picker-items'
import type { NativeChatMessage } from '../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { NativeChatResolvedPrompt } from '../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { NativeChatContextUsageSummary } from '../../../../src/shared/native-chat/native-chat-context-usage-summary'
import type { NativeChatAwaitingInput } from '../../../../src/shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { PendingNativeChatImage } from './composer/attachments/mobile-native-chat-image-attachment'
import type { MobilePastedImages } from './composer/attachments/mobile-native-chat-composer-paste'
import type { MobileNativeChatStructuredComposer } from './composer/commands/mobile-native-chat-structured-composer'
import type { MobileNativeChatSessionOptionPickersProps } from './input/session-options/MobileNativeChatSessionOptionPickers'
import type { MobileChatAttentionRead } from './status/use-mobile-chat-attention-read'
import type { MobileNativeChatStatus } from './status/mobile-native-chat-session-status'
import type { OlderPagePhase } from './transcript/ingestion/use-mobile-older-page-loader'
import type {
  NativeChatLiveTurnIndicator,
  NativeChatSettledTurns
} from '../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import type { ComponentProps } from 'react'
import type { MobileNativeChatSendProps } from './composer/MobileNativeChatComposer'
import type { MobileNativeChatPromptCard } from './input/prompts/MobileNativeChatPromptCard'
import type { MobileNativeChatFailedSend } from './composer/delivery/use-mobile-native-chat-send-error'
import type { MobileNativeChatHostOutage } from './status/mobile-native-chat-host-outage'
import type { MobileNativeChatAgentNotice } from './status/mobile-native-chat-agent-presence-copy'
import type { MobileNativeChatPendingItem } from './transcript/projection/mobile-native-chat-render-data'
import type { MobileAgentInstall } from './install/use-mobile-agent-install'
import type { MobileWorkerApprovals } from './input/prompts/use-mobile-worker-approvals'

// unreachable: the host is out and nothing can wait for it, so the composer gives way to why.
/** `agent-exited`: the pane's agent is gone, so Send would type into a bare shell. */
export type MobileNativeChatInputLockReason =
  | 'disconnected'
  | 'unreachable'
  | 'waiting'
  | 'agent-exited'

export type MobileNativeChatViewProps = MobileNativeChatSendProps &
  Omit<ComponentProps<typeof MobileNativeChatPromptCard>, 'answering' | 'requiresTerminal'> & {
    // Keep raw messages to distinguish loading from a loaded transcript filtered to empty.
    itemNavigation?: MobileSessionItemNavigation | null
    /** Workers' open prompts for a coordinator chat; shown above the chat's own prompt. */
    workerDock?: readonly WorkerDockEntry[]
    workerApprovals?: MobileWorkerApprovals
    messages: NativeChatMessage[]
    folded: NativeChatMessage[]
    status: MobileNativeChatStatus
    error?: string
    // Permanent read failure replaces the pane because further chat actions cannot succeed.
    readFailedFinally?: boolean
    onRetryRead?: () => void
    /** A sent /clear hid the old rows: show a blank list until its divider lands, not the new-chat copy. */
    clearing?: boolean
    agent?: string | null
    sessionLive?: boolean
    /** The turn is live: working, or waiting on the reader. */
    agentWorking?: boolean
    canStop?: boolean
    awaitingInput?: NativeChatAwaitingInput | null
    structuredActivityUi?: boolean
    turnIndicator?: NativeChatLiveTurnIndicator | null
    workingStartedAt?: number | null
    settledTurns?: NativeChatSettledTurns | null
    turnJournal?: NativeChatTurnJournal | null
    showsTurnDiffs?: boolean
    /** A stored copy or the first read, until a live frame confirms the transcript. */
    transcriptLoading?: boolean
    /** Sent once the transcript's end is on screen; null where showing the chat reads nothing. */
    attentionRead?: MobileChatAttentionRead | null
    receipts?: ReadonlyMap<string, NativeChatResolvedPrompt> | null
    actionablePromptIds?: readonly string[]
    onStop?: () => void
    // The overlay already gates partial text against authoritative transcript replacement.
    streaming: string | null
    hasMore?: boolean
    olderPages?: OlderPagePhase
    onLoadEarlier?: (maxPages?: number) => void
    // Fence send completion by route identity after tab/view switches.
    sendSurfaceId: string
    /** The structured session this chat shows, where its cards' answers go; null before it has one. */
    sessionId?: string | null
    /** Cross-agent target staged for the next send, snapshotted when queueing offline. */
    pickedTargetSelection?: StructuredAgentSessionTargetSelection
    getSendCompletionGeneration: () => number
    getComposerEditGeneration: () => number
    pending: MobileNativeChatPendingItem[]
    onWithdrawPending?: (id: string) => void
    // Retain local preview URIs after authoritative image messages replace optimistic rows.
    imagePreviewsByMessageId?: Record<string, string[]>
    composerScopeKey?: string | null
    draftKey: string | null
    onComposerTextChange: (text: string) => void
    onAttachImage?: () => void
    onPasteImages?: (paste: MobilePastedImages) => void
    attachments?: PendingNativeChatImage[]
    onRemoveAttachment?: (id: string) => void
    isAttaching?: boolean
    inputLockReason?: MobileNativeChatInputLockReason | null
    /** Why a `disconnected` lock holds: which host is out, and Reconnect when it can help. */
    hostOutage?: MobileNativeChatHostOutage | null
    /** The terminal chat's agent has exited, whatever else holds the input. */
    agentExited?: boolean
    /** What became of a terminal chat's agent: exited, or back after an exit. */
    agentNotice?: MobileNativeChatAgentNotice | null
    // Report send failures here only while mounted; the route uses a toast otherwise.
    sendErrorMessage?: string | null
    onClearSendError?: () => void
    failedSend?: MobileNativeChatFailedSend
    /** Present for an error that stays until dismissed, such as a failed Continue. */
    onDismissSendError?: () => void
    filePaths?: string[]
    onNeedFiles?: (query: string) => void
    /** How a picked file is written when the chat runs in a workspace sub-folder. */
    fileReference?: (path: string) => string | undefined
    skillDiscovery?: NativeChatSkillDiscoverySnapshot
    onNeedSkills?: () => void
    sessionOptions?: MobileNativeChatSessionOptionPickersProps | null
    contextUsage?: NativeChatContextUsageSummary | null
    promptSuggestion?: string | null
    structuredComposer?: MobileNativeChatStructuredComposer | null
    askRequiresTerminal?: boolean
    promptKey?: string | null
    /** Setup while the agent is missing from the chat's computer; sending waits for it. */
    agentInstall?: MobileAgentInstall | null
    /** The failed start the composer says until the agent runs again. */
    startFailure?: NativeChatMessage | null
    onOpenFile?: (relativePath: string) => void
    keyboardInset?: number
  }
