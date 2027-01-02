import type { OfferedDispatchOutcome } from '../delivery/structured-agent-session-input-admission'
import type {
  AgentJournalMcpApp,
  McpAppToolResult
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { StructuredMessageSteeringInputs } from '../../../../shared/agent-session/options/codex-message-compiler'
import type * as McpOpt from '../../../../shared/agent-session/options/protocol/agent-session-mcp'
import type { PrepareStructuredRewind } from './structured-agent-session-rewind-contract'
import type { ProviderProcessCloseOptions } from '../../../provider-process/provider-process-close'
import type { CopyStructuredAgentSessionConversation } from './structured-agent-session-conversation-copy-input'
import type { CodexAccountUsageRead } from '../../../rate-limits/providers/codex/codex-rpc-rate-limit-mapper'
import type { AgentSessionLaunchAccountProof } from '../../../runtime/agent-session/ownership/agent-session-owner-proof'
import type { StructuredAgentSessionDispatchInput } from './structured-agent-session-dispatch-input'
import type { StructuredAgentSessionAdapterControls as AdapterControls } from './structured-agent-session-adapter-account'
import type {
  AgentSessionRewindFork,
  AgentSessionRewindSupport
} from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
// The host owns journal/lease authority; adapters report delivery uncertainty without guessing.

import type { AgentJournalTurnItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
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
import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionCloseObserver } from './structured-agent-session-adapter-stop'
import type { StructuredAgentSessionGoneRun } from '../host/structured-agent-session-conversation-open'
import type * as pendingRepair from '../delivery/structured-agent-session-pending-gone-run-commit'
/** `unknown` (no timely, correlated answer) skips this idle stop and asks again later. */
export type AgentSessionIdleConfirmation = 'idle' | 'busy' | 'unknown'

import type { AgentSessionCommandAdmission } from './structured-agent-session-dispatch-outcome'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { AgentSessionPromptResponse } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type {
  StructuredAgentSessionStartupAttempt,
  StructuredAgentSessionAcquisitionReceipt as AcquisitionReceipt
} from '../startup/structured-agent-session-startup-attempt-contract'
import type { AgentSessionCreatePhaseRecorder } from '../../../observability/agent-session-instrumentation'
import type { AgentSessionStartFailure } from '../startup/structured-agent-session-start-failure'
import type * as ProviderOpen from '../startup/structured-agent-session-provider-open-contract'
import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'

import type {
  StructuredAgentSessionLiveOptions,
  StructuredAgentSessionOptionProjection
} from '../options/structured-agent-session-option-models'

export type AgentSessionAcquisition = {
  process: AgentSessionProcessIdentity
  /** Spawn-time handles only; protocol handles come from open. */
  link?: AgentSessionProviderHandleLink
  /** Exact host-local child identity, even when acquisitions reuse a durable fence. */
  acquisitionGeneration: string
  /** Required discriminated account proof from the winning connection or reattach. */
  launchAccount: AgentSessionLaunchAccountProof
  /** Operational saved-account key when the home alone can't say (see `launchAccountKey`). */
  accountKey?: string
  /** Selection the launch was prepared for, when a failed restore leaves `accountKey` elsewhere. */
  accountTarget?: string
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
  /** Orca compacts an idle chat on its own. */
  idle?: true
}

export type * from './structured-agent-session-dispatch-outcome'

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
  /** Relay connection dropped before exit was observed; exit was not proven from the agent itself. */
  outcomeLost?: true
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
  ProviderOpen.StructuredAgentSessionProviderOpenResult & {
    type: 'options-reported'
    /** A live command changed the selection, conditional on the prior input still being current. */
    commandSelection?: {
      clientMessageId: string
      /** Without an `effort` key, only the model must still match. */
      previous: { model: string; effort?: string }
      next: { model?: string; effort?: string }
    }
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
    targetAccount?: TargetAccount
    restartAccountCurrent?: RestartAccountCheck
    startedFor?: string | undefined
    passiveRelayRebind?: boolean | undefined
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

export type StructuredAgentSessionMcpApps = {
  callTool(
    sessionId: string,
    /** `confirmed`: the person allowed a call the agent would otherwise run unasked. */
    call: {
      server: string
      tool: string
      arguments: Record<string, unknown>
      confirmed?: true | { target: string }
      source?: { app: AgentJournalMcpApp; itemId: string; confirmationOwner: string | null }
    }
  ): Promise<McpAppToolResult>
  readResource(sessionId: string, read: { server: string; uri: string }): Promise<unknown>
}

export type StructuredAgentSessionAdapter = AdapterControls & {
  readAccountUsage?(record: AgentSessionRecord, signal: AbortSignal): Promise<CodexAccountUsageRead>
  /** The `/mcp` panel's read or action on the chat's MCP servers; never enters the mutation queue. */
  manageMcp?(
    record: AgentSessionRecord,
    operation: McpOpt.AgentSessionMcpOperation
  ): Promise<McpOpt.AgentSessionMcpResult>
  /** An MCP App's requests, answered by the running agent that ran its tool; never starts one. */
  mcpApps?: StructuredAgentSessionMcpApps
  /** Records the person's approval of one action the agent's automatic review denied; the retry is
   *  still reviewed. False: no running agent to record it. */
  approveAutoReviewDenial?(input: {
    sessionId: string
    threadId: string
    event: Record<string, unknown>
  }): Promise<boolean>
  open: ProviderOpen.StructuredAgentSessionProviderOpen
  supportsCreate?(location: AgentSessionExecutionLocation, agent: string): boolean
  /** Keep runtime/location support in adapter data for remote enablement. */
  supportsLocation?(location: AgentSessionExecutionLocation): boolean
  /** Spawn once per reservation; use its token/fence because the store rejects mismatched handles. */
  acquire(input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition>
  /** Reap failed acquisitions; true proves child exit, root-only proof throws AgentSessionAcquisitionRootExitObservedError. */
  releaseAcquisition?(input: { sessionId: string }): Promise<boolean>
  hasOwnedAcquisition?(sessionId: string): boolean
  stoppedAcquisition?(sessionId: string): AcquisitionReceipt | undefined
  dispatch(input: StructuredAgentSessionDispatchInput): Promise<OfferedDispatchOutcome>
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
    executionOptions?: AgentSessionExecutionOptions
    command: StructuredAgentSessionCommandRun
  }): Promise<AgentSessionCommandAdmission>
  /** Rejection proves refusal (goalsDisabled: the agent's config turns goals off); thrown changes have unknown effects. */
  changeThreadGoal?(input: {
    sessionId: string
    fence: number
    change: AgentSessionThreadGoalChange
    /** Existing recorded goals require set to create a new objective, never rewrite the old one. */
    replacesGoal: boolean
    executionOptions?: AgentSessionExecutionOptions
    signal?: AbortSignal
  }): Promise<{ ok: true } | { ok: false; rejected: string; goalsDisabled?: true }>
  /** Derive unanswered retained work from the live child; false without one. */
  holdsDispatch?(sessionId: string): boolean
  /** Background calls the provider still holds when a chat reaches a usage limit. */
  usageLimitWork?(id: string): { command: boolean; schedule: boolean } | undefined
  /** Settles once a usage limit's missing reset for `turnItemId` was read or given up on. */
  usageLimitResetRead?(sessionId: string, turnItemId: string): Promise<void> | undefined
  /** Fresh answer before an idle stop: provider-declared work keeps the child; undefined has none to ask. */
  confirmIdle?(sessionId: string): Promise<AgentSessionIdleConfirmation> | undefined
  /** Settle provider child work whose process exited or idle hold elapsed; true when new evidence was queued. */
  reconcileStaleChildWork?(sessionId: string): boolean
  /** The root turn the live child is running, null when idle; absent when the agent cannot say. */
  liveTurnId?(sessionId: string): string | null | undefined
  /** Narrow declared steering to the live acquisition's negotiated support. */
  steeringMode?(sessionId: string): 'inject' | 'queue' | undefined
  /** The live agent takes another send now though earlier ones are still unread: it reads every
   *  waiting send together. Otherwise later sends wait for the earlier one's turn. */
  takesSendNow?(sessionId: string): boolean
  /** The running turn only waits for input, so agent mail may end it though `steeringMode` queues. */
  takesMailNow?(sessionId: string): boolean
  /** Model-step queue boundary while background work keeps a prompt open, or while the provider
   *  runs turns of its own back to back: `'drain'` drains queued follow-ups now; `'hold'` keeps
   *  later mail behind boundary-eligible follow-ups until it settles. */
  queueBoundaryState?(sessionId: string): 'drain' | 'hold' | undefined
  /** The live child opened in another approval mode than requested and this input picks another model. */
  requiresModelTransitionRestart?(input: {
    sessionId: string
    fence: number
    executionOptions?: AgentSessionExecutionOptions
  }): boolean
  /** The live child runs an older CLI binary or version than the currently installed one;
   *  `'pending'` means a reattached replay must finish acking before replacement. */
  requiresCliUpgradeRestart?(
    sessionId: string,
    fence: number,
    owesWork: () => Promise<boolean>
  ): Promise<boolean | 'pending'> | boolean
  /** A start now would run a newer CLI than the chat's agent. `saved` stands in for what an agent
   *  not attached, or not heard from since, can't say. `unknown` allows one replacement, no wait. */
  newerCliInstalled?(
    chat: Pick<AgentSessionRecord, 'sessionId' | 'provider'>,
    saved: { version?: string; cwd?: string | null }
  ): Promise<boolean | 'unknown'>
  /** Stable until the kept agent's replay is durable and acknowledged. */
  pendingReplay?(sessionId: string): Promise<void> | undefined
  /** An update of this chat's CLI was verified, so `newerCliInstalled` must read again. */
  noteCliUpdated?(sessionId: string): void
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
  commandsPending?(sessionId: string, includeRecovery?: boolean): boolean | undefined
  refreshCommands?(sessionId: string): Promise<void>
  atRestCommands?: StructuredAgentSessionAtRestCommands
  /** Claim the live callback, build reply, commit journal CAS, then answer; reject unbuildable replies before commit. */
  answerPrompt(input: {
    sessionId: string
    itemId: string
    kind: 'approval' | 'question'
    response: AgentSessionPromptResponse
    fence: number
    commit: () => Promise<void>
    /** Called once Orca handed a reply to the agent's input, with the items whose answers it
     *  carried; a write that fails after that is not seen here. */
    handedOff?: (itemIds: readonly string[]) => void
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
  /** Live helper-agent background command state for in-turn model-wait holds. */
  helperBackgroundCommand?(sessionId: string): { running: boolean; endedAt?: number } | undefined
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
    purpose?: 'conversation-name' | 'prompt-suggestion' | 'member-selection'
    model?: string
    signal?: AbortSignal
    shouldExecute?: () => boolean
  }): Promise<string | null>
  /** Copy the provider conversation without changing the chat’s ID; omit for CLI-based forks. */
  copyConversation?: CopyStructuredAgentSessionConversation
  /** Before a gone run is settled: import its agent's own history (no child), ending a turn it finished. */
  catchUpGoneRun?(input: StructuredAgentSessionGoneRun): Promise<'incomplete' | void>
  /** Read-only exact-turn usage-limit proof for a foreground root settled during a transient outage. */
  proveGoneRunUsageLimit?(
    input: pendingRepair.StructuredAgentSessionPendingGoneRunProofInput
  ): Promise<pendingRepair.GoneRunUsageLimitProof>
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
  /** A person's client is starting the session's agent and may subscribe only after it has launched. */
  promptSuggestionReaderExpected?(sessionId: string): void
  /** Prepare an open provider session for chat deletion before closing it (e.g. interrupt/unsubscribe subtree). */
  prepareChatDelete?(sessionId: string, rootThreadIds?: readonly string[]): Promise<void>
  /** True proves child exit; root/processless verdicts throw only after finalization (stopAgentSessionProviderRoot). */
  closeSession?(
    sessionId: string,
    observeClose?: AgentSessionCloseObserver,
    options?: ProviderProcessCloseOptions
  ): Promise<boolean>
  /** Sink-failure shutdown leaves exit recovery unexpected. */
  forceCloseSession?(sessionId: string, observeClose?: AgentSessionCloseObserver): Promise<boolean>
  /** Teardown without requiring a future-resume cursor. */
  disposeSession?(
    sessionId: string,
    observeClose?: AgentSessionCloseObserver,
    options?: ProviderProcessCloseOptions
  ): Promise<boolean>
  /** Acknowledge only after dead-child, lease and journal ownership release. */
  acknowledgeSessionRelease?(sessionId: string, acquisition?: AcquisitionReceipt): void
}

export type RestartAccountCheck = (key: string | undefined, apiKey?: boolean) => boolean
/** `cardId`: the queued card a restart send became, which keeps it through each redelivery. */
export type { RestartSelection } from '../host/structured-agent-session-account-move-transition'
