import type { ClaudeStatusLineRateLimits } from '#shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { PublishChildWorkEvidence } from '../../native-chat/agent-session-wire/observations/structured-agent-session-host-status-feed'
import type { ClaudeStartupOutcome } from './startup/claude-structured-startup-outcome'
import type {
  ClaudeCliFlagCheck,
  ClaudeCliFlagFact
} from '../cli-capabilities/claude-cli-flag-support'
import type { NewerClaudeCheck } from '../cli-capabilities/claude-newer-cli'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type {
  ClaudeStreamJsonConnection,
  openClaudeStreamJsonConnection
} from '../claude-stream-json-connection'
import type { ClaudeStructuredLaunch } from './launch/claude-structured-launch-resolution'
import type { ClaudeLiveFullAccess } from './permissions/claude-structured-inbound-control'
import type { StructuredAgentSessionModelEvidence } from '../../native-chat/agent-session-wire/options/structured-agent-session-model-evidence'
import type { StructuredLaunchRequest } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { ClaudeJournalTranslator } from './journal/claude-journal-translator-contract'
import type { ClaudePromptRegistry } from './permissions/claude-prompt-registry'
import { ClaudeJournalBoundDelivery } from './journal/claude-journal-bound-delivery'
import { cancelProcessAcquisition } from '@orca/process-host/cancel-process-acquisition'
import type { AgentSessionFastModeState } from '#shared/agent-session/agent-session-wire'
import type { ClaudeBackgroundTaskTracker } from '../background-tasks/claude-background-task-tracker'
import type { ClaudeChildWorkDecoder } from '../child-work/claude-child-work-decoder'
import type { ClaudeLiveSchedules } from '../child-work/claude-live-schedules'
import type { ClaudeSlashCommandCatalog } from '../command-catalog/claude-slash-command-catalog'
import type { ClaudeAtRestCommandCatalog } from '../command-catalog/claude-at-rest-commands'
import type { ClaudeInitProof } from './startup/claude-structured-init-proof'
import type { ClaudeLaunchExternalAuth } from './startup/claude-external-auth'
import type { AgentSessionProviderHandleLink } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { ClaudeNamingInputs } from '../conversation-naming/claude-naming-invocation'
import type { ClaudeAccountOverrideNotice } from './startup/claude-account-override-notice'
import type { ClaudeInitializeFacts } from './startup/claude-structured-session-startup'

import type { ClaudeStructuredSessionEvent } from './lifecycle/claude-structured-session-event'
import type { ClaudeModelCommand } from './turns/claude-model-command'
import type { ClaudePromptSuggestionPause } from './claude-prompt-suggestion-pause'
import type { ClaudeMcpSkills } from './mcp-skills/claude-mcp-skills'

import type {
  ClaudeDispatchWaiter,
  ClaudeHeldSendState,
  ClaudeLateDispatchOutcome
} from './claude-structured-dispatch-state'

export type ClaudeBypassRefusal = 'settings' | 'restricted' | 'not-launched'

/** Why a Full access chat runs another mode, for its warning. */
export type ClaudeFullAccessRefusalReason = ClaudeBypassRefusal | 'started-outside'

/** `retryAt` for refusals that pass with time; `model` / `fastMode` hold the choice Claude refused under. */
export type ClaudeAutoUnsettled =
  | { kind: 'time'; retryAt: number }
  | { kind: 'model'; model: string | undefined }
  | { kind: 'fast-mode'; fastMode: string | undefined }
export type ClaudeStructuredSessionAdapterDeps = {
  namingInputs?: (record: AgentSessionRecord) => Promise<ClaudeNamingInputs>
  namingRecord?: (sessionId: string) => AgentSessionRecord | null | undefined
  atRestCommands?: ClaudeAtRestCommandCatalog
  resolveLaunch: (input: StructuredLaunchRequest) => Promise<ClaudeStructuredLaunch>
  newerCli?: NewerClaudeCheck
  resolveLaunchEnv?: () => Promise<Record<string, string>> | Record<string, string>
  onEvent?: (event: ClaudeStructuredSessionEvent) => void
  bindAccountRateLimits?: (
    home: string,
    accountId: string
  ) => ((event: ClaudeStatusLineRateLimits) => void) | undefined
  /** The user renamed the session with Claude's own command; delivered after the frame's journaling. */
  onUserRenamed?: (sessionId: string, name: string) => void
  /** Direct settlement path for provider-proven late dispatch outcomes. */
  onDispatchSettledLate?: (input: { sessionId: string } & ClaudeLateDispatchOutcome) => void
  /** The sends the child holds changed; told after the frame that changed them. */
  onHeldSendsChanged?: (input: { sessionId: string }) => void
  /** Delivered after journaling; producer writes corrections to the reporting child's rows. */
  onChildWorkEvidence?: PublishChildWorkEvidence
  openConnection?: typeof openClaudeStreamJsonConnection
  readProcessStartTime?: (pid: number) => Promise<number | null>
  mintLinkId?: () => string
  mintAcquisitionGeneration?: () => string
  now?: () => number
  requestTimeoutMs?: number
  persistHandle?: (input: {
    sessionId: string
    providerSessionId: string
    leafUuid: string | null
    fence: number
  }) => Promise<void>
  logger?: StructuredAgentSessionLogger
  /** Host opt-in for Claude native precompute compaction; read at startup and before fresh turns. */
  backgroundCompaction?: () => boolean
  /** Advance the durable resume point in place at a turn end; bookkeeping, never a turn failure. */
  persistResumePoint?: (input: {
    sessionId: string
    providerSessionId: string
    leafUuid: string
    fence: number
  }) => Promise<void>
}

export type ClaudeSession = ClaudeHeldSendState & {
  historyCatchUp?: AbortController
  connection: ClaudeStreamJsonConnection
  providerSessionId: string
  /** Latest main-chain message seen on the live stream, mid-turn included. */
  leafUuid: string | null
  /** `leafUuid` at the last completed turn; the only leaf close and exit persist. */
  turnEndLeafUuid: string | null
  fence: number
  acquisitionGeneration: string
  prompts: ClaudePromptRegistry
  /** Bounded identities for dispatches settled without an echo; a late replay still accepts one. */
  retiredDispatchWaiters: ClaudeDispatchWaiter[]
  /** Once a retired waiter is evicted, legacy content-only replay matching is unsafe. */
  replayContentFallbackBlocked: boolean
  options: Map<string, string>
  reportedOptions: {
    model?: string
    effort?: string
    fastMode?: boolean
    reportedPermissionMode?: string | null
  }
  /** CLI-resolved env/settings for the next request; lower priority than held options and turn reports. */
  appliedOptions?: { model?: string; effort?: string; ultracode?: boolean }
  /** CLI settings resolved before a turn changed them, when no launch override hid that value. */
  configuredDefaults?: { model?: string; effort?: string }
  fastModeState?: AgentSessionFastModeState
  fastModePerSessionOptIn?: boolean
  /** Mutation sequence of the last model report; newer writes outrank it. */
  reportedModelMutation: number
  /** What the host was told Claude reported. A refused write keeps it, though it retires the
   *  execution proof `reportedModelMutation` guards. */
  modelEvidence: StructuredAgentSessionModelEvidence
  /** The latest accepted model switch, whose settings read alone may settle `modelEvidence`. */
  modelSwitch?: symbol
  /** A session-scope refusal fallback this process runs until an accepted model write; a pick awaits its turn. */
  modelFallback?: { model: string; replaced: string; picked?: true }
  /** The latest `/model` message, until Claude's settings answer after it ends. */
  modelCommand?: ClaudeModelCommand
  /** Model picks so far; a `/model` message prepared across one does not outrank it. */
  modelPicks?: number
  /** A `/model` that worked; until a pick, messages queued with a choice it or an earlier one
   *  replaced do not undo it. */
  commandedModel?: { model: string; replaced: (string | undefined)[] }
  /** Options whose recorded value the provider reported, not merely accepted. */
  confirmedOptions: Set<string>
  /** Inputs carried by launch or accepted controls, independent of provider reports. */
  appliedInputOptions: Map<string, string>
  /** What Orca put on this process's command line, and the mode it opened in; this process only. */
  launchIntent?: { permissionMode?: string; model?: string }
  /** The chat was saved in Plan when this process was acquired. */
  savedPlan?: boolean
  /** A kept agent's mode for its next message: picked since it launched, or never written yet. */
  keptModeOwed?: string
  /** The number of the chat's latest live pick (`claude-permission-picks`); none before one. */
  permissionPick?: number
  firstRootInit?: { permissionMode: string | null }
  /** Claude's own effective settings turn bypass off for this process (startup `get_settings`). */
  bypassDisabled?: boolean
  /** Claude accepted a bypass switch in this process, which overrules a start outside it. */
  bypassAccepted?: boolean
  /** Why Claude refused a bypass switch, where one told; a settings read or start says settings. */
  bypassRefusal?: ClaudeBypassRefusal
  /** The Full access refusal warning this process last wrote; a change gets a new row. */
  fullAccessRefusalNoticeId?: string
  /** This process's warning rows: a random id and a count, so each is a new row at the bottom. */
  fullAccessRefusalNotices?: { process: string; count: number }
  /** Counts permission mode requests, so a fallback written after Claude answers never lands
   *  over a newer request. */
  permissionModeRequests?: number
  /** The startup `get_settings` read; settles once its facts are recorded, never rejects. */
  startupSettings?: Promise<void>
  /** Claude's settings turn auto mode off for this process (startup `get_settings`, or a refusal). */
  autoDisabled?: boolean
  /** Claude last refused auto for a reason that can pass (availability, model, Fast mode), or
   *  left the switch unanswered; says when asking again can get a different answer. */
  autoUnsettled?: ClaudeAutoUnsettled
  /** Full access processes only: Claude's mode in wire order, ahead of `reportedOptions`. */
  orderedPermissionMode?: (() => string | null | undefined) | null
  /** This process's auto-approval, told each live pick. */
  liveFullAccess?: ClaudeLiveFullAccess
  /** Fast was omitted from launch settings and must be applied before message input. */
  fastModeAtStart: boolean
  /** Read-only look-around sessions never toggle background compaction. */
  readOnly?: boolean
  /** Set on a run that saves no transcript, so its tokens still count. */
  recordUsage?: (message: Record<string, unknown> | null) => void
  /** Last `precomputeCompactionEnabled` value applied to this process, when known. */
  backgroundCompactionApplied?: boolean
  /** True when user/project/policy Claude settings explicitly disabled precompute compaction. */
  backgroundCompactionOptedOut?: boolean
  /** Serializes startup and turn-boundary `applyFlagSettings` writes for background compaction. */
  backgroundCompactionSync?: Promise<void>
  /** Value for which `applyFlagSettings` last failed, preventing per-turn retry stalls until toggled. */
  backgroundCompactionFailedFor?: boolean
  /** The uploads whose folders this process was last given, once its writes so far settle; null
   *  until one has read the chat's claims. */
  attachmentGrant?: Promise<ReadonlySet<string> | null>
  /** Claude is compacting the conversation: set by a root `compacting` status, cleared by the
   *  next root status, a result or idle. */
  compacting?: boolean
  /** Rechecks this child's CLI support; absent where the launch had no flag support to ask. */
  cliFlag?: ClaudeCliFlagCheck
  /** Whether the CLI answers live effort and Fast changes; `unknown` ones are rechecked, then tried. */
  flagSettingsControl?: ClaudeCliFlagFact
  promptSuggestionPause?: ClaudePromptSuggestionPause
  /** CLI-advertised protocol capabilities from init; gates interrupt-receipt handling. */
  capabilities: readonly string[]
  backgroundTasks: ClaudeBackgroundTaskTracker
  childWork: ClaudeChildWorkDecoder
  schedules: ClaudeLiveSchedules
  /** Commands seeded by init and updated by later init or commands_changed frames. */
  commands: ClaudeSlashCommandCatalog
  mcpSkills?: ClaudeMcpSkills
  /** Monotonic fence advanced when a dispatch starts, including unresolved dispatches. */
  dispatchSequence: number
  /** Latest dispatch Claude echoed or answered; stdin is ordered, so it has read every earlier one. */
  latestReadDispatchSequence: number
  /** Fences overlapping option writes so a late completion cannot restore stale state. */
  settingsObservation?: { pending: boolean }
  optionMutationSequence: number
  /** Latest resume point written at a turn end; close and exit persist after it settles. */
  resumePointWrite?: { leafUuid: string; settled: Promise<void> }
  /** Last `{ providerSessionId, leafUuid }` durably saved for this session. */
  persistedHandle?: { providerSessionId: string; leafUuid: string | null }
  /** Shared durable-close write; a failed write clears this for a retry. */
  closePersistence?: Promise<void>
  /** Shared full close/finalization operation; a failed operation clears this for a retry. */
  closeFinalization?: Promise<boolean>
  /** Set only after the durable close write succeeds, before lifecycle emission. */
  closeFinalized?: boolean
  /** Set once `ended` has been emitted, so a persistence retry cannot repeat it. */
  closeEnded?: boolean
  translator: ClaudeJournalTranslator | null
  events: StructuredAgentSessionEventSink | undefined
  delivery: ClaudeJournalBoundDelivery
  unbindReadingControl?: () => void
  /** Provider identity and initialize proof retained for the host-awaited open. */
  link: AgentSessionProviderHandleLink
  /** True when Claude routes through a custom endpoint, 3P provider, or external credential. */
  usesExternalAuth?: boolean
  /** Says an environment credential won over the saved account; taken by the first turn. */
  accountOverrideNotice?: ClaudeAccountOverrideNotice | null
  initialization: {
    facts?: Promise<ClaudeInitializeFacts>
    proof: ClaudeInitProof
    account: ClaudeStructuredLaunch['account']
    /** The launch env's ANTHROPIC_CUSTOM_HEADERS carry a credential Claude sends without a login. */
    launchSendsCustomAuthHeader: boolean
    /** Launch-time non-secret external-auth flags; settings env overrides once read. */
    launchExternalAuth: ClaudeLaunchExternalAuth
    accountRecipe?: ClaudeStructuredLaunch['accountRecipe']
    resumesTranscript: boolean
    /** The account home the child writes its transcript in, pinned at launch. */
    claudeConfigDir: string
    cwd: string
    /** The child's environment, which decides the config files Claude reads. */
    env: Record<string, string>
    mcpServers?: ClaudeStructuredLaunch['options']['mcpServers']
    plugins?: readonly unknown[]
    history: { leafUuid: string | null; covered: boolean; contextActivity: number }
    onLateRefusal: (error: Error) => void
    startup: ClaudeStartupOutcome
  }
}

/** Retain observed exits until settlement so delayed acquisition cleanup can find their proof. */
export type ClaudeSessionExit = {
  observedAt: number
  connection: ClaudeStreamJsonConnection
  session: ClaudeSession
  error: Error
  /** The exit path's first proof attempt; retries must observe this result. */
  closePromise?: Promise<boolean>
  /** Shared lifecycle settlement for concurrent proof retries. */
  settlementPromise?: Promise<void>
  /** Never-rejecting cleanup/settlement barrier for exits observed before lifecycle publication. */
  publication?: Promise<void>
}

export type ClaudeAcquisitionAttempt = {
  connection: ClaudeStreamJsonConnection | null
  prompts: ClaudePromptRegistry
  delivery: ClaudeJournalBoundDelivery
  published: boolean
  cancelled: boolean
  exitProven: boolean
  finished: Promise<void>
  finish: () => void
  /** The resolved launch: its account words a sign-in failure, its Command a start that exited. */
  launch?: Pick<
    ClaudeStructuredLaunch,
    'account' | 'pathToClaudeCodeExecutable' | 'configuredProgram' | 'prefixArgs' | 'env' | 'cwd'
  >
}

export function createClaudeAcquisitionAttempt(
  prompts: ClaudePromptRegistry
): ClaudeAcquisitionAttempt {
  const { promise: finished, resolve } = Promise.withResolvers<void>()
  const attempt: ClaudeAcquisitionAttempt = {
    connection: null,
    prompts,
    delivery: new ClaudeJournalBoundDelivery(undefined, () => attempt.published),
    published: false,
    cancelled: false,
    exitProven: false,
    finished,
    finish: resolve
  }
  return attempt
}

export class ClaudeAcquisitionRegistry {
  private readonly attempts = new Map<string, ClaudeAcquisitionAttempt>()
  private closing = false

  get size(): number {
    return this.attempts.size
  }

  start(
    sessionId: string,
    prompts: ClaudePromptRegistry
  ): { previous: ClaudeAcquisitionAttempt | undefined; attempt: ClaudeAcquisitionAttempt } {
    if (this.closing) {
      throw new Error('claude structured session adapter is closing')
    }
    const previous = this.attempts.get(sessionId)
    const attempt = createClaudeAcquisitionAttempt(prompts)
    this.attempts.set(sessionId, attempt)
    return { previous, attempt }
  }

  assertCurrent(sessionId: string, attempt: ClaudeAcquisitionAttempt): void {
    if (this.closing || attempt.cancelled || this.attempts.get(sessionId) !== attempt) {
      throw new Error(`claude session ${sessionId} was superseded while being acquired`)
    }
  }

  get(sessionId: string): ClaudeAcquisitionAttempt | undefined {
    return this.attempts.get(sessionId)
  }

  deleteIfCurrent(sessionId: string, attempt: ClaudeAcquisitionAttempt): void {
    if (this.attempts.get(sessionId) === attempt) {
      this.attempts.delete(sessionId)
    }
  }

  restoreIfCurrent(
    sessionId: string,
    replacement: ClaudeAcquisitionAttempt,
    previous: ClaudeAcquisitionAttempt
  ): void {
    if (this.attempts.get(sessionId) === replacement) {
      this.attempts.set(sessionId, previous)
    }
  }

  sessionIds(): IterableIterator<string> {
    return this.attempts.keys()
  }

  close(): void {
    this.closing = true
  }
}

export async function cancelClaudeAcquisitionAttempt(
  attempt: ClaudeAcquisitionAttempt | undefined
): Promise<boolean> {
  if (!attempt) {
    return true
  }
  return cancelProcessAcquisition({
    cancel: () => {
      attempt.cancelled = true
      attempt.delivery.dispose()
    },
    connection: () => attempt.connection,
    exitProven: () => attempt.exitProven,
    finished: attempt.finished
  })
}

export type ClaudeAcquireCallbacks = {
  /** Publishes the session, its start ending admitted first so its exit is never missed. */
  publish: (session: ClaudeSession) => void
  deliver: (
    attempt: ClaudeAcquisitionAttempt,
    sessionId: string,
    event: () => void,
    payload?: unknown
  ) => void
  emit: (
    session: ClaudeSession | null,
    events: StructuredAgentSessionEventSink | undefined,
    event: ClaudeStructuredSessionEvent
  ) => void
  /** Records why this child ended, before its last output has drained. */
  recordExitEnding: (sessionId: string, attempt: ClaudeAcquisitionAttempt, error: Error) => void
  handleExit: (sessionId: string, attempt: ClaudeAcquisitionAttempt, error: Error) => void
  /** The root exited during a close Orca began: finishes that close for this exact child. */
  finishClose: (sessionId: string, attempt: ClaudeAcquisitionAttempt) => void
  trackBackgroundWrite?: (write: Promise<void>) => void
  settleExit: (sessionId: string, exit: ClaudeSessionExit) => Promise<void>
  /** Whether a reader shows the session's prompt suggestions, or its creator just started it. */
  promptSuggestionsRead?: (sessionId: string) => boolean
}
