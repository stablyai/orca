import type { StructuredMessageSteeringInputs } from '../../../../shared/agent-session/options/codex-message-compiler'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpResult
} from '../../../../shared/agent-session/options/protocol/agent-session-mcp'
import type { PrepareStructuredRewind } from './structured-agent-session-rewind-contract'
import type { ProviderProcessCloseOptions } from '../../../provider-process/provider-process-close'
import type { NativeCopyCoverage } from '../../agent-session-journal/context-epochs/journal-history-origin'
import type { StructuredAgentSessionConversationCopyInput } from './structured-agent-session-conversation-copy-input'
import type { CodexAccountUsageRead } from '../../../rate-limits/providers/codex/codex-rpc-rate-limit-mapper'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { StructuredAgentSessionAdmitFreshInput } from '../delivery/structured-agent-session-input-admission'
import type { AiVaultConversationCopy } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type { StructuredAgentSessionAdapterControls } from './structured-agent-session-adapter-account'
import type {
  AgentSessionRewindFork,
  AgentSessionRewindSupport
} from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
// The host owns journal/lease authority; adapters report delivery uncertainty without guessing.

import type {
  AgentJournalAnsweredTurnIdentity,
  AgentJournalMessageItem,
  AgentJournalTurnItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  AgentSessionExecutionLocation,
  AgentSessionProcessIdentity,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAtRestCommands } from '../options/structured-agent-session-at-rest-commands'
import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionThreadGoalChange } from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { AgentSessionVoiceEvent } from '../../../../shared/agent-session/agent-session-voice-conversation'
import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionCloseObserver } from './structured-agent-session-adapter-stop'
import type { StructuredAgentSessionGoneRun } from '../host/structured-agent-session-conversation-open'
/** `unknown` (no timely, correlated answer) skips this idle stop and asks again later. */
export type AgentSessionIdleConfirmation = 'idle' | 'busy' | 'unknown'

import type { AgentJournalDispatchRejection } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { AgentSessionPromptResponse } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type {
  StructuredAgentSessionStartupAttempt,
  StructuredAgentSessionAcquisitionReceipt as AcquisitionReceipt
} from '../startup/structured-agent-session-startup-attempt-contract'
import type { AgentSessionCreatePhaseRecorder } from '../../../observability/agent-session-instrumentation'
import type { AgentSessionStartFailure } from '../startup/structured-agent-session-start-failure'
import type {
  StructuredAgentSessionProviderOpen,
  StructuredAgentSessionProviderOpenResult
} from '../startup/structured-agent-session-provider-open-contract'

import type {
  StructuredAgentSessionLiveOptions,
  StructuredAgentSessionOptionProjection
} from '../options/structured-agent-session-option-models'

export type AgentSessionAcquisition = {
  accountRecipe?: ClaudeAccountRecipe
  process: AgentSessionProcessIdentity
  /** Spawn-time handles only; protocol handles come from open. */
  link?: AgentSessionProviderHandleLink
  /** Exact host-local child identity, even when acquisitions reuse a durable fence. */
  acquisitionGeneration: string
  /** The account home this child launched under, when its launch follows the selection. */
  accountHome?: AgentSessionAccountHome
  /** The home a chat with no conversation yet moved to at this launch, which it keeps. */
  movedAccountHome?: AgentSessionAccountHome
  /** Which saved account this child launched on, when the home alone can't say (see
   *  `launchAccountKey`). */
  accountKey?: string
  /** Billing/auth identity recorded on `launchedAccount.accountId` when distinct from `accountKey`. */
  launchedAccountId?: string
}

/** The host creates the command’s running turn; the child translator ends it and writes its result. */
export type StructuredAgentSessionCommandRun = {
  clientMessageId: string
  turnId: string
  identity: AgentJournalItemIdentity
  resultIdentity: AgentJournalItemIdentity
  running: AgentJournalTurnItem
  /** Only agents declaring `compactInstructions` receive this. */
  instructions?: string
}

/** Commands may answer in place without echoing provider items. */
export type AgentSessionCommandAdmission =
  | AgentSessionDispatchOutcome
  | { state: 'accepted'; providerIdentity: null }

/** Execution evidence only, never picker defaults; steers report their running turn’s choices. */
export type AgentSessionRanOptionsEvidence = { ranOptions?: Readonly<Record<string, string>> }

export type AgentSessionDispatchOutcome =
  | ({
      state: 'accepted'
      providerIdentity: AgentJournalItemIdentity
      /** The running turn it joined, which another send opened. */
      answeredInTurn?: AgentJournalAnsweredTurnIdentity
    } & AgentSessionRanOptionsEvidence)
  /** Transport admission stays pending until provider acknowledgement; elapsed time never proves unknown delivery. */
  | ({ state: 'admitted' } & AgentSessionRanOptionsEvidence)
  /** Generate rejection words with agentSessionFailureWords; answeredInTurn identifies an already-ended answering turn. */
  | ({
      state: 'rejected'
      answeredInTurn?: AgentJournalAnsweredTurnIdentity
    } & AgentJournalDispatchRejection)
  /** Unsettled calls never authorize automatic resend. */
  | { state: 'unknown'; reason: string }

export type StructuredAgentSessionEndedEvent = {
  type: 'ended'
  sessionId: string
  /** Log only; failure supplies user-facing wording. */
  reason: string
  /** Absent means provider exit without extra detail; host faults retain their own classification. */
  failure?: SubmissionRejectionFact
  cause: 'unexpected-exit' | 'requested-close'
  /** An unexpected exit Orca caused by stopping the agent after its own failure; log only. */
  closedByOrca?: true
  deathEvidenceKind?: 'kill-delivered'
  /** Execution-host observations from a requested provider close, when available. */
  processExit?: {
    root: 'live' | 'unverifiable' | 'exited'
    workload: 'live' | 'unverifiable' | 'exited'
  }
  fence: number
  acquisitionGeneration: string
  /** Observed child exit supplies interrupted-turn end time. */
  observedAt?: number
  /** Failed startup proves none of its handed-over work ran. */
  startupUnanswered?: true
  /** A kept agent that had ended before this acquisition reattached it: no send reached it. */
  endedBeforeAcquire?: true
}

/** Readiness never waits for optional option reports. */
export type StructuredAgentSessionOptionsReportedEvent =
  StructuredAgentSessionProviderOpenResult & {
    type: 'options-reported'
    sessionId: string
    fence: number
    acquisitionGeneration: string
  }

export type StructuredAgentSessionLifecycleEvent =
  | StructuredAgentSessionEndedEvent
  | StructuredAgentSessionOptionsReportedEvent
  | StructuredAgentSessionRetiringEvent

/** A logical failure stops input immediately; only a later ended event proves writer death. */
export type StructuredAgentSessionRetiringEvent = {
  type: 'retiring'
  sessionId: string
  reason: string
  failure: SubmissionRejectionFact
  fence: number
  acquisitionGeneration: string
  observedAt: number
}

export type StructuredAgentSessionProviderChildPhase = 'starting' | 'ready'

/** Host passes the whole startup attempt; optional fields permit minimal adapter test inputs. */
export type StructuredAgentSessionAcquireInput = Pick<
  StructuredAgentSessionStartupAttempt,
  'identity' | 'fence' | 'spawnToken'
> &
  Partial<Omit<StructuredAgentSessionStartupAttempt, 'identity' | 'fence' | 'spawnToken'>> & {
    recordPhase?: AgentSessionCreatePhaseRecorder
    /** Persist process identity before handshake so mid-start crashes leave a recoverable owner; returned process must match. */
    onSpawned?: (process: AgentSessionProcessIdentity) => Promise<void>
  }

export type StructuredAgentSessionSetOptionInput = {
  sessionId: string
  key: string
  value: string
  fence: number
  /** Stop/close/quit aborts cannot wait for hung option writes; self-bounded adapters may ignore the signal. */
  signal?: AbortSignal
}

type AdapterControls = StructuredAgentSessionAdapterControls

export type StructuredAgentSessionAdapter = AdapterControls & {
  readAccountUsage?(record: AgentSessionRecord, signal: AbortSignal): Promise<CodexAccountUsageRead>
  /** The `/mcp` panel's read or action on the chat's MCP servers; never enters the mutation queue. */
  manageMcp?(
    record: AgentSessionRecord,
    operation: AgentSessionMcpOperation
  ): Promise<AgentSessionMcpResult>
  /** Records the person's approval of one action the agent's automatic review denied; the retry is
   *  still reviewed. False: no running agent to record it. */
  approveAutoReviewDenial?(input: {
    sessionId: string
    threadId: string
    event: Record<string, unknown>
  }): Promise<boolean>
  open: StructuredAgentSessionProviderOpen
  supportsCreate?(location: AgentSessionExecutionLocation, agent: string): boolean
  /** Keep runtime/location support in adapter data for remote enablement. */
  supportsLocation?(location: AgentSessionExecutionLocation): boolean
  /** Spawn once per reservation; use its token/fence because the store rejects mismatched handles. */
  acquire(input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition>
  /** Reap failed acquisitions; true proves child exit, root-only proof throws AgentSessionAcquisitionRootExitObservedError. */
  releaseAcquisition?(input: { sessionId: string }): Promise<boolean>
  hasOwnedAcquisition?(sessionId: string): boolean
  stoppedAcquisition?(sessionId: string): AcquisitionReceipt | undefined
  dispatch(input: {
    sessionId: string
    clientMessageId: string
    body: AgentJournalMessageItem
    /** Apply immutable submission choices only to this dispatch. */
    executionOptions?: AgentSessionExecutionOptions
    /** Abort only before provider write, preserving the original signal reason so the host knows it was unwritten. */
    signal?: AbortSignal
    fence: number
    /** Preserve submission time as the opened turn’s requestedAt. */
    requestedAt?: number
    beforeDispatch?: () => Promise<void>
    /** Whether the host still owns this exact child after asynchronous preparation. */
    isCurrent?: () => boolean
    admitFreshInput?: StructuredAgentSessionAdmitFreshInput
    /** Mark preparation before choices mutate the provider. */
    onInputPreparation?: () => void
    /** Checkpoint between choice application and execution-evidence capture. */
    onExecutionSnapshot?: () => void
  }): Promise<AgentSessionDispatchOutcome>
  /** Narrow declared rewind per session; agent supplies the resting-session answer. */
  rewindSupport?(sessionId: string, agent?: string): AgentSessionRewindSupport
  prepareRewind?: PrepareStructuredRewind
  /** Observe lost-reply rewind effects without repeating; keptTurnId null means no turns retained. */
  recoverRewind?(input: {
    sessionId: string
    fence: number
    signal?: AbortSignal
    beforeTurnId: string
    keptTurnId: string | null
    threadId?: string
  }): Promise<{ ok: true } | { ok: false; reason: AgentSessionRewindReason }>
  rewind?(input: {
    sessionId: string
    fence: number
    beforeTurnId: string
  }): Promise<{ ok: true } | { ok: false; reason: AgentSessionRewindReason }>
  /** Save the rewind fork before changing journal/record; refusals preserve the conversation, even at rest. */
  forkForRewind?(input: {
    record: AgentSessionRecord
    beforeMessage: { sessionId: string; uuid: string }
    rewindOperationId: string
  }): Promise<
    { ok: true; fork: AgentSessionRewindFork } | { ok: false; reason: AgentSessionRewindReason }
  >
  /** Return provider compaction admission; translator ends the command turn unless child-exit recovery does first. */
  compact?(input: {
    sessionId: string
    fence: number
    command: StructuredAgentSessionCommandRun
  }): Promise<AgentSessionCommandAdmission>
  /** Rejection proves refusal; thrown changes have unknown effects. */
  changeThreadGoal?(input: {
    sessionId: string
    fence: number
    change: AgentSessionThreadGoalChange
    /** Existing recorded goals require set to create a new objective, never rewrite the old one. */
    replacesGoal: boolean
    executionOptions?: AgentSessionExecutionOptions
    signal?: AbortSignal
  }): Promise<{ ok: true } | { ok: false; rejected: string }>
  /** The live child's native voice for its own thread; the client owns the media, and `emit`
   *  receives this attempt's frames until one is terminal. Absent when the agent has none. */
  startVoiceConversation?(input: {
    sessionId: string
    offerSdp: string
    /** Sent only when the live child lists it; otherwise the provider's default voice speaks. */
    voice?: string
    emit: (event: AgentSessionVoiceEvent) => void
  }): { stop: () => void }
  /** Voices the live child offers for that voice session; null without a live child or a listing. */
  listVoiceConversationVoices?(sessionId: string): Promise<string[] | null>
  /** Derive unanswered retained work from the live child; false without one. */
  holdsDispatch?(sessionId: string): boolean
  /** Fresh answer before an idle stop: provider-declared work keeps the child; undefined has none to ask. */
  confirmIdle?(sessionId: string): Promise<AgentSessionIdleConfirmation> | undefined
  /** The root turn the live child is running, null when idle; absent when the agent cannot say. */
  liveTurnId?(sessionId: string): string | null | undefined
  /** Narrow declared steering to the live acquisition's negotiated support. */
  steeringMode?(sessionId: string): 'inject' | 'queue' | undefined
  /** The live child opened in another approval mode than requested and this input picks another model. */
  requiresModelTransitionRestart?(input: {
    sessionId: string
    fence: number
    executionOptions?: AgentSessionExecutionOptions
  }): boolean
  /** Captures only this input's pending answer/output in the supplied live acquisition. */
  capturePendingOutput?(input: {
    sessionId: string
    clientMessageId: string
    fence: number
    generation: string
  }): (() => boolean) | undefined
  /** Undefined without a live child; then the host conservatively treats unanswered sends as held. */
  heldSends?(sessionId: string): ReadonlySet<string> | undefined
  /** Prove this acquisition’s root alive for lease renewal; absent/false falls back to PID probing. */
  holdsLiveProviderProcess?(sessionId: string, acquisitionGeneration: string): boolean
  /** This acquisition reattached a kept agent that had already ended; it only replays its output. */
  endedBeforeAcquire?(sessionId: string, acquisitionGeneration: string): boolean
  /** This exact acquisition's ending before the host committed it ready, as the adapter reads it. */
  startupEnding?(
    sessionId: string,
    acquisitionGeneration: string
  ): AgentSessionStartFailure | undefined
  /** The start's owner finished: nothing reads this acquisition's ending any more. */
  retireStartup?(sessionId: string, acquisitionGeneration: string): void
  /** Undefined preserves the client catalog when the provider reports none. */
  readCommands?(sessionId: string): AgentSessionSlashCommand[] | undefined
  atRestCommands?: StructuredAgentSessionAtRestCommands
  /** Claim the live callback, build reply, commit journal CAS, then answer; reject unbuildable replies before commit. */
  answerPrompt(input: {
    sessionId: string
    itemId: string
    kind: 'approval' | 'question'
    response: AgentSessionPromptResponse
    fence: number
    commit: () => Promise<void>
  }): Promise<void>
  setOption(
    input: StructuredAgentSessionSetOptionInput
  ): Promise<void | Readonly<Record<string, string>>>
  /** Opt in only when setOption can update idle metadata without a provider turn. */
  canSetOptionWhileIdle?(input: StructuredAgentSessionSetOptionInput): boolean
  /** A saved model pick, even of the unchanged value; a child on a provider fallback applies it next turn. */
  noteModelPick?(input: { sessionId: string; fence: number }): void
  /** Finite live compiler facts for this exact child, without a proposed card. */
  captureMessageSteeringInputs?(input: {
    sessionId: string
    fence: number
    acquisitionGeneration: string | null
  }): StructuredMessageSteeringInputs
  /** Synchronous capability projection; never acquires inventory or changes saved intent. */
  projectOptions?(
    sessionId: string,
    options: Readonly<Record<string, string>>
  ): StructuredAgentSessionOptionProjection | undefined
  /** Memory projection only; optional native observations belong to provider activity. */
  readOptions?(input: {
    sessionId: string
    fence: number
  }): Promise<StructuredAgentSessionLiveOptions>
  /** A fresh independent text task; never acquires or writes a turn in the chat. */
  generateText?(input: {
    agent: string
    accountHome: AgentSessionAccountHome
    prompt: string
    shouldExecute?: () => boolean
  }): Promise<string | null>
  /** Copy the provider conversation without changing the chat’s ID; omit for CLI-based forks. */
  copyConversation?(
    input: StructuredAgentSessionConversationCopyInput
  ): Promise<AiVaultConversationCopy & { resumeCursor?: string; coverage?: NativeCopyCoverage }>
  /** Before a gone run is settled: import its agent's own history (no child), ending a turn it finished. */
  catchUpGoneRun?(input: StructuredAgentSessionGoneRun): Promise<void>
  /** Give the agent's own conversation the user's chat name, as the agent's own rename would:
   *  through the live child holding that conversation, otherwise at rest. Best effort. */
  renameProviderSession?(input: {
    record: AgentSessionRecord
    providerSessionId: string
    name: string
  }): Promise<void>
  /** Capture native invocation inputs at the committed explicit occurrence. */
  nameProviderConversation?(input: {
    record: AgentSessionRecord
    name: string
    sequence: number
    inheritance?: boolean
  }): Promise<void> | undefined
  stopProviderNaming?(): void
  /** The session gained its first, or lost its last, reader that shows prompt suggestions. */
  promptSuggestionInterestChanged?(sessionId: string, wanted: boolean): void
  /** True proves child exit; root/processless verdicts throw only after finalization (stopAgentSessionProviderRoot). */
  closeSession?(
    sessionId: string,
    observeClose?: AgentSessionCloseObserver,
    options?: ProviderProcessCloseOptions
  ): Promise<boolean>
  /** Sink-failure shutdown leaves exit recovery unexpected. */
  forceCloseSession?(sessionId: string): Promise<boolean>
  /** Teardown without requiring a future-resume cursor. */
  disposeSession?(
    sessionId: string,
    observeClose?: AgentSessionCloseObserver,
    options?: ProviderProcessCloseOptions
  ): Promise<boolean>
  /** Acknowledge only after dead-child, lease and journal ownership release. */
  acknowledgeSessionRelease?(sessionId: string, acquisition?: AcquisitionReceipt): void
}
