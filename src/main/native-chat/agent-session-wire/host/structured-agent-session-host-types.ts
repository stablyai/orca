import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { ReplayProgress } from '../startup/structured-agent-session-replay-progress'
import type { ConfiguredPermissionModeReader } from '../operations/structured-agent-session-provider-handoff'
import type { SupersededRunCheck } from '../recovery/superseded-scheduled-automation-sessions'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type * as usageLimitAccounts from '../recovery/structured-agent-session-usage-limit-account-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkerDockPresence } from '../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import type * as modelCatalogs from '../../agent-model-catalog/agent-model-catalog-service-contract'
import type { StructuredAgentSessionIdleSweepDeps } from '../termination/structured-agent-session-idle-sweep'
import type * as IdleRefresh from './structured-agent-session-idle-child-history-refresh'
import type { createStructuredAgentSessionConversationLifetime as createLifetime } from '../termination/structured-agent-session-conversation-lifetime'
import type { UnsentSendHold } from '../../agent-session-journal/queued-messages/journal-unsent-send-hold'
import type { AgentSessionStopOutcome } from '../providers/structured-agent-session-adapter-stop'
import type * as failures from '../observations/structured-agent-session-request-failures'
import type { StructuredAgentSessionCommandHandoverContext } from '../operations/structured-agent-session-command-turn'
import type { ProviderSwitchedHook } from '../operations/structured-agent-session-provider-switch-commit'
import type { StructuredAgentSessionAcquireAborts } from '../startup/structured-agent-session-acquire-aborts'
import type { StructuredAgentSessionDeliveryOrder } from '../delivery/structured-agent-session-delivery-order'
import type { StructuredAgentSessionRanRecorder } from '../options/structured-agent-session-ran-options'
import type * as inputAdmission from '../delivery/structured-agent-session-input-admission'
import type { StructuredAgentSessionStatusFeedDeps } from '../observations/structured-agent-session-status-feed-deps'
import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionOwnerProbe as OwnerProbe } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AccountQuotaDemand } from '#shared/agent-accounts/next-account-in-order'
import type * as accounts from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { UsageLimitAccountScope } from '../recovery/structured-agent-session-usage-limit-account-scope'
import type * as Wire from '../../../../shared/agent-session/agent-session-wire'
import type { JournalWriterCommit } from '../../agent-session-journal/writing/journal-writer-changes'
import type { AgentSessionWireRefusal } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { SetAgentSessionUserName } from '../../../runtime/agent-session/records/agent-session-record-conversation-name'
import type { AgentSessionRecoveryCapsule } from '../../../runtime/agent-session/records/recovery/agent-session-recovery-capsule'
import type { AgentSessionSpawnTokenScan } from '../../../runtime/agent-session/ownership/agent-session-spawn-token-process-scan'
import type { JournalSqlDatabase } from '../../agent-session-journal/database/journal-sql-database'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { DeferredStructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import type { JournalStopSettle } from '../../agent-session-journal/queued-messages/queued-message-pause-marks'
import type { AgentJournalTypedBy } from '#shared/agent-session/journal/agent-journal-typed-by'
import type { QueuedMessageOwed } from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import type * as Provider from '../providers/structured-agent-session-adapter'
import type {
  StructuredAgentSessionChildEndCause,
  StructuredAgentSessionEvictedBy,
  StructuredAgentSessionStopCause
} from '../termination/structured-agent-session-stop-cause'
import type { AgentSessionAttachParams } from '../acquisition/structured-agent-session-attach'
import type { StructuredAgentSessionStatusSink } from '../observations/structured-agent-session-status-ownership'

import type { ProviderDetachedJobs } from '../../../provider-process/provider-detached-jobs'
import type { StructuredAgentSessionLogger } from './structured-agent-session-logger'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { StructuredAgentSessionStartupLimits } from '../startup/structured-agent-session-startup-attempt-contract'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionSwitchResult } from '../../../../shared/agent-session/requests/agent-session-switch-execution'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionTurnContext } from '../structured-agent-session-turn-context'
import type { StructuredAgentSessionRewindCheckpoints } from '../../checkpoints/rewind-checkpoint-host'
import type { StructuredSidecarPromptSuggestionsHostHook } from '../../prompt-suggestions/structured-prompt-suggestion-wiring'

type AccountHome = accounts.AgentSessionAccountHome

export type StructuredAgentSessionCaller = {
  callerKey: string
  clientKind?: 'mobile' | 'runtime'
  /** Proven by the caller's transport, never inferred from an unnamed/runtime client. */
  userClient?: 'desktop' | 'mobile'
  /** Consent-owning paired desktop, including the authenticated parent of a delegated phone. */
  telemetryOwnerKey?: string
  readsOptionsWithoutModel?: boolean
  /** Whether this client can use `agent`; absent means it can use any. */
  readsAgent?: (agent: string) => boolean
}

/** Reveal record-authoritative identity; unreadable chats retain tabs for failure display and Retry. */
export type StructuredAgentSessionReveal = {
  sessionId: string
  workspaceId: string
  agent: StructuredAgentId
  readable: boolean
  /** Read refusal; host-only, never published. */
  openRefusal?: AgentSessionWireRefusal
}

export type StructuredAgentSessionProviderChildIdentity = {
  readonly generation: string | null
  readonly fence: number
}

/** Bound to the exact child: once closing, input stays stopped and later operations join. */
type StructuredAgentSessionChildClose = {
  /** Retain the first Stop cause through all joined requests. */
  readonly cause: StructuredAgentSessionStopCause
  readonly evictedBy?: StructuredAgentSessionEvictedBy
  onEvicted?: () => void
  /** Quit leftovers recover as crash state on next open. */
  readonly quit?: true
  /** Caller confirmed the child was idle before stopping it (idle sweep/release or idle quit). */
  readonly resting?: true
  readonly reason: string | null
  readonly failure?: SubmissionRejectionFact
  stopOutcome?: AgentSessionStopOutcome
  /** Fold Stop before settling work; repeated unnamed personal closes reopen settlement. */
  recorded: Promise<JournalStopSettle | null>
  /** Order child exit at the Stop request; repeated requests advance this boundary. */
  requestedAt: AgentJournalCursor
}

/** Written only by structured-agent-session-provider-child. */
export type StructuredAgentSessionProviderChild = StructuredAgentSessionProviderChildIdentity & {
  /** No input or authoritative options until host open settles. */
  phase: Provider.StructuredAgentSessionProviderChildPhase
  /** Models the live agent's CLI is too old for, as their refusals name them. */
  refusedModels?: readonly string[]
  /** The version those saved before a reattach name. */
  refusedCliVersion?: string
  /** MCP servers handed to the agent whose session open has not answered yet, memory-only. */
  startingMcpServers?: readonly string[]
  /** Immutable, memory-only opening send ID; distinguishes its restart from another start. */
  readonly startedFor?: string
  /** Launch-time permission mode, memory-only (updated if a first-start Auto falls back to Ask). */
  permissionMode?: AgentChatPermissionChoice
  /** The account home it was launched under, in memory only; absent when its adapter reports none. */
  readonly accountHome?: AccountHome
  /** The saved account it launched on, when its home can't tell (memory only). */
  readonly accountKey?: string
  /** Selection it was prepared for, when a failed restore leaves `accountKey` elsewhere (memory only). */
  readonly accountTarget?: string
  /** The launch source that may publish observations for this child. */
  readonly catalogSource?: modelCatalogs.AgentModelCatalogSource
  /** Read adapter-held sends at each decision. */
  readonly heldSends?: () => ReadonlySet<string> | undefined
  readonly exitObservation?: DeferredStructuredAgentSessionEventSink['exitObservation']
  /** Set synchronously if this child's adapter reported a lost relay outcome before serialized close finished. */
  outcomeLost?: true
  close?: StructuredAgentSessionChildClose
}

/** Writer death proof comes only from stopAgentSessionProviderRoot or observed exit. */
export type StructuredAgentSessionStopVerdict = {
  rootGone: boolean
  deathEvidenceKind?: 'kill-delivered'
}

/** Memory-only last-child outcome distinguishes Stop from failure in delivery. */
export type StructuredAgentSessionEndedChild = StructuredAgentSessionProviderChildIdentity &
  StructuredAgentSessionStopVerdict & {
    /** host-stop fails pending startup; user-stop is intentional. */
    cause: StructuredAgentSessionChildEndCause
    /** Diagnostic only; never used for decisions. */
    reason: string | null
    /** Defaults to provider exit without details. */
    failure?: SubmissionRejectionFact
    duringStartup: boolean
    /** A kept agent that had ended before its acquisition: queued sends never reached it. */
    endedBeforeAcquire?: true
    /** Relay connection dropped before exit was observed from the agent itself. */
    outcomeLost?: true
    startedFor?: string
    observedAt?: number
    /** Order exit against acceptance; requested closes retain their original Stop boundary. */
    endedAt: AgentJournalCursor
  }

/** Conversation state outlives its provider children. */
export type StructuredAgentSessionHostSession = {
  workChanged?: () => void
  activityRead?: Promise<void>
  switchCommand?: { invocationId: string; completion: Promise<AgentSessionSwitchResult> }
  /** Enter only through session-map set, which binds delivery. */
  readonly journal: AgentSessionJournal
  params: AgentSessionAttachParams
  /** Read-only conversations own no child and prove neither child exit nor lease release. */
  child: StructuredAgentSessionProviderChild | null
  lastPlanWrite?: JournalWriterCommit['planWrite']
  lastProviderTurnCommit?: IdleRefresh.StructuredAgentSessionTurnCommit
  lastEndedChild?: StructuredAgentSessionEndedChild
  replayProgress?: ReplayProgress
  /** A pick made during startup wins even if the user picks the launch value again. */
  permissionPickedAtFence?: number
  /** Invalidates cached current work when generation ends without a row or lease write. */
  operationalRevision?: number
  restartSelection?: Provider.RestartSelection
  /** Messages whose failed start last saved its reason in the chat. */
  startFailureSavedFor?: readonly string[]
  workerContinue?: { id: string; refused: () => void }
  /** One live restart action owns progress. */
  restartResume?: NonNullable<Wire.AgentSessionStatusSummary['restartResume']> & {
    operationId: string
  }
}

export type StructuredAgentSessionHostDeps = {
  bindWorkerRuntime?: (id: string) => ((ran?: Record<string, string>) => void) | undefined
  readWorkerDockPresence?: (sessionId: string) => WorkerDockPresence | undefined
  /** The read gate's group membership, as a non-throwing predicate; absent means every session. */
  sessionMembershipCurrent?: (sessionId: string) => boolean
  store: AgentSessionRecordStore
  adapter: Provider.StructuredAgentSessionAdapter
  /** Capabilities come from registry declarations, never adapters. */
  agents: StructuredAgentRegistry
  /** Advisory recovery storage, independent of conversation backups. */
  recoveryCapsule?: AgentSessionRecoveryCapsule
  journalDatabase: JournalSqlDatabase
  claimKeyId: string
  probeOwner?: (record: AgentSessionRecord) => Promise<OwnerProbe>
  probeOwners?: (records: readonly AgentSessionRecord[]) => Promise<Map<string, OwnerProbe>>
  /** Request recovery exit only; lease release needs a later proven-absent probe. */
  stopOwnerProcess?: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => void
  /** null means process enumeration is unsupported, never empty. */
  scanSpawnTokenProcesses?: () => Promise<AgentSessionSpawnTokenScan | null>
  mintSpawnToken?: () => string
  resolveLaunchArgs?: (
    provider: AgentSessionRecord['provider']
  ) => Promise<string[] | undefined> | string[] | undefined
  /** Whether the agent's current launch arguments set an effort. */
  launchArgsSetEffort?: (provider: AgentSessionRecord['provider']) => Promise<boolean>
  /** The environment a chat of `provider` starts from now; its saved conversations are found there. */
  resolveLaunchEnv?: (provider: AgentSessionRecord['provider']) => Promise<Record<string, string>>
  openCodeProfileStatus?: (
    record: AgentSessionRecord
  ) => 'present' | 'removed' | 'unknown' | undefined
  /** Resolve the target login on this chat's host, including a replacement for a removed profile. */
  resolveSwitchAccountHome?: accounts.SwitchAccountHomeResolver
  /** Release gate for send-bound agent selections; production uses the shared gate. */
  isProviderSwitchReleased?: () => boolean
  /** Execution-host path for a new floating session. */
  resolveWorkspacePath?: (workspaceId: string) => Promise<string>
  /** Where checkpoints of a chat running in `folder` belong; null refuses them. */
  checkpointFolder: (location: AgentSessionRecord['location'], folder: string) => string | null
  /** Scoped incremental path resolver sharing one repo/folder/metadata lookup across calls. */
  createWorkspacePathResolver?: () => (workspaceId: string) => Promise<string | null>
  /** Whether Orca no longer has the workspace a chat ran in; absent: never. */
  isWorkspaceGone?: (workspaceId: string, hostId: ExecutionHostId) => boolean
  /** Whether picking another saved Antigravity account moves this usage-limited chat; absent: never. */
  canSwitchAntigravityAccount?: (record: AgentSessionRecord) => Promise<boolean>
  now?: () => number
  /** Absent: no agent is known to have left a job running. */
  readDetachedJobs?: (agentPid: number) => Promise<ProviderDetachedJobs>
  idleSweep?: Pick<StructuredAgentSessionIdleSweepDeps, 'intervalMs' | 'idleMs' | 'onTick'>
  /** Read when a turn ends and again before compacting, so a settings change applies at once. */
  idleCompaction?: { enabled: () => boolean }
  usageLimitAutoContinue?: usageLimitAccounts.UsageLimitAccountSwitching & {
    isEnabled: (provider?: string) => boolean
    isAccountSwitchingEnabled?: () => boolean
    subscribe: (changed: () => void) => () => void
    isWorkspaceAsleep: (id: string, host?: ExecutionHostId, awake?: boolean) => boolean
    /** The hold scope of a launch at `home` and its polled usage; undefined when it can't hold. */
    accountUsage?: (
      provider: AgentSessionRecord['provider'],
      home: AccountHome
    ) => Promise<UsageLimitAccountScope | undefined>
    /** Synchronous witness of every source `accountUsage` reads; an attribution holds while it does. */
    accountWitness?: (provider: AgentSessionRecord['provider']) => string
    /** The saved account a start of this chat would launch on now, where one home holds several
     *  (agy's); undefined when its agent names none. */
    launchAccountId?: (record: AgentSessionRecord) => string | undefined
    /** Normalizes a persisted hit account ID (e.g. a prior-boot direct login) before attribution. */
    normalizeHitAccountId?: (provider: AgentSessionRecord['provider'], accountId: string) => string
    /** Fallback hit identity for a pre-fix cut whose launch recorded no `accountId`. */
    legacyHitAccountId?: (record: AgentSessionRecord, home: AccountHome) => string | undefined
    moveAccountLabel?: (provider: string, id: string) => string | undefined
    /** A saved account's name for the person, as the row shows it. */
    accountLabel?: (
      provider: AgentSessionRecord['provider'],
      accountId: string
    ) => usageLimitAccounts.UsageLimitAccountLabel | undefined
    /** The account a start would use now: its name, and whether it shows room where the chat's own
     *  home can't tell. `saved` is its id where one home holds several. */
    pickedAccount?: (
      provider: AgentSessionRecord['provider'],
      saved: string | undefined,
      demand: AccountQuotaDemand | undefined,
      now: number
    ) => { label?: string; room?: boolean }
    /** Called when the provider's selected saved account changed; returns the unsubscribe. */
    subscribeAccounts?: (changed: () => void) => () => void
    /** Called when the set of providers with an open usage-limited chat changes. */
    setUsageLimitedProviders?: (providers: ReadonlySet<AgentSessionRecord['provider']>) => void
    /** Earliest reset among other cooling-down accounts when switching is on. */
    earliestSwitchResetAt?: (r: AgentSessionRecord, now: number, at?: number) => number | undefined
    /** Whether automatic account switching is currently enabled on this host. */
    isAutomaticAccountSwitchingOn?: (provider?: string) => boolean
    /** Lowers a provider's switch floor if needed so the user's explicit switch pick covers this cut. */
    allowSwitchForCut?: (provider: string | undefined, turnEndedAt?: number) => void
    /** True when a chat belongs to a scheduled automation run already replaced by a newer run. */
    isSupersededRun?: SupersededRunCheck
  }
  /** Asked before a waiting message runs; throws for one that may not. */
  assertQueuedMessageAllowed?: (
    sessionId: string,
    messageId: string,
    typedBy: AgentJournalTypedBy | undefined
  ) => void
  /** The chat is a paused bot's own: it starts no turn, and its queue waits. `founding`: not saved yet. */
  /** 'leaving': its bot is being moved to another computer. 'unavailable': it waits for its new owner. */
  chatPaused?: (
    sessionId: string,
    founding?: AgentSessionConversationView
  ) => boolean | 'leaving' | 'unavailable'
  /** Settles once this start has carried on what the last run cut; groups go on from there. */
  restartContinued?: () => Promise<unknown>
  startupLimits?: Partial<StructuredAgentSessionStartupLimits>
  /** Absent means no dispatch ownership. */
  hasOpenDispatch?: IdleRefresh.DispatchWorkCheck
  /** Explicit switch admission also includes direct chat assignments, even at rest. */
  hasOwedSwitchWork?: (record: AgentSessionRecord) => boolean
  /** Read-only custody for an agent's queued mail or Task; absent: always owed. */
  queuedAgentMessageOwed?: (sessionId: string, from: AgentMessageSource) => QueuedMessageOwed
  /** A message the session took: one that opens its turn or joins its running one; must not throw. */
  onMessageAdmitted?: (message: AdmittedMessage) => void
  /** Advisory tab-hidden notice; failures are logged. */
  onSessionTabHidden?: (sessionId: string, tabId?: string) => void
  /** A permission pick committed, by `callerKey`; must not throw. */
  onPermissionPicked?: (sessionId: string, callerKey: string) => void
  /** Throws while a terminal may still write the record's head conversation; run before a spawn. */
  assertNoTerminalWriter?: (record: AgentSessionRecord) => Promise<void>
  /** Where every failure the host carries on past is reported. Required: a host without one would
   *  drop exactly the failures nobody sees in the UI. */
  logger: StructuredAgentSessionLogger
  onRequestFailure?: (failure: failures.StructuredAgentSessionRequestFailure) => void
  /** A kept provider ended before it could be reattached, and its journal has settled. */
  onKeptAgentGone?: (sessionId: string, fence: number, journal: AgentSessionJournal) => void
  /** A provider died on its own with no running or failed request to carry the news. */
  onIdleProviderDeath?: (death: failures.StructuredAgentSessionIdleDeath) => void
  /** A person's close ended a running provider; must not throw. */
  onUserClosedProvider?: (closed: { sessionId: string; fence: number }) => void
  /** A chat's provider switched on disk; failures are caught and logged so switching never breaks. */
  onProviderSwitched?: ProviderSwitchedHook
  /** A /clear committed in the same session. Never awaited: bot writes can wait on work that closes chats. */
  onContextCleared?: (record: AgentSessionRecord, clearedAt: number) => Promise<void>
  /** Derives an effective target pick for targetless independent turns (e.g. owner bot Home following a saved default change). */
  resolveDefaultTargetSelection?: (
    record: AgentSessionRecord
  ) => StructuredAgentSessionTargetSelection | undefined
  /** The mode `agent` starts this chat in when nothing sets one: its bot's Permissions, else the
   *  Settings default. Absent: Ask. */
  configuredPermissionMode?: ConfiguredPermissionModeReader
  onChildEnded?: (sessionId: string) => Promise<void>
  /** Every committed journal batch, after request-failure observation; must not throw. */
  observeCommittedRows?: (
    sessionId: string,
    journal: AgentSessionJournal,
    rows: JournalWriterCommit | undefined
  ) => void
  /** replay distinguishes restored/projected state from fresh journal events. */
  onSessionStatusChanged?: StructuredAgentSessionStatusFeedDeps['onStatusChanged']
  /** Its conversation closed, or queued or background work may have ended with no status change; must not throw. */
  onSessionAtRest?: (sessionId: string) => void
  /** Publishes held sessions; absent means no structured sessions in status-store readers. */
  statusSink?: StructuredAgentSessionStatusSink
  /** Absent catalog reads return unknown. */
  modelCatalog?: modelCatalogs.AgentModelCatalogService
  /** A bot's look-around or tidy-up launches and runs its turns asking, whatever its chat chose. */
  isReadOnlySession?: (sessionId: string) => boolean
  /** An ephemeral session saves no provider history on disk, so usage-limit auto-continue skips it. */
  ephemeralSession?: (sessionId: string) => boolean
  /** True when the session may fall back to Ask after failing only Auto's CLI version gate. */
  autoVersionFallback?: (agent: string, installed: string, min: string, id: string) => boolean
  /** The account home a start of this chat would launch under now, read without side effects;
   *  null for an agent whose chats keep the account they were created on. The default read may
   *  throw while that account's folder is missing; `identity` names it regardless. */
  launchAccountHome?: (
    record: AgentSessionRecord,
    purpose?: 'read' | 'identity'
  ) => Promise<AccountHome | null>
  /** The MCP servers a chat's agent launched with from Orca (a bot's own, the host list's), against
   *  what its next launch would get; a chat that got none never refreshes for tools. */
  launchTools?: {
    /** Rereads the tools, so it also sees edits made outside Orca. */
    changed: (sessionId: string) => Promise<boolean>
    /** No I/O: whether Orca itself changed or signed in to the tools since launch. */
    outdated: (sessionId: string) => boolean
    /** The host-list servers the running chat got that Orca has since removed or changed. */
    hostChanges?: (sessionId: string) => Promise<ReadonlyMap<string, 'removed' | 'changed'>>
  }
  conversationNaming?: StructuredAgentSessionConversationNaming
  /** What rides ahead of a person's words for this host; absent adds nothing. */
  turnContext?: StructuredAgentSessionTurnContext
  /** A turn here that ends this way is no news (a bot's look-around: its owner hears through Up
   *  next and the failure rule); absent: only the quiet marker is. */
  quietTurnEnd?: QuietTurnEnd
  /** Whether a workspace is a bot's home, whose quiet-marker answers previews skip; absent: none is. */
  isBotHome?: (workspaceId: string) => boolean
  /** Whether a teammate's own workspace in a shared agent's Home holds the chat's tab, which this
   *  host's tab table never records; absent: none does. */
  teammateListsChat?: (sessionId: string, workspaceId: string) => boolean
  /** Carries the user's chat name into the agent's own conversation; never delays the caller. */
  nameProviderConversation?: (record: AgentSessionRecord) => void
  /** Host-installed checkpoint coordinator, attached by StructuredAgentSessionHost for recovery paths. */
  rewindCheckpoints?: StructuredAgentSessionRewindCheckpoints
  sidecarPromptSuggestions?: StructuredSidecarPromptSuggestionsHostHook
}

/** Whether a turn of this session that ended with this outcome is no news. */
/** `usageLimited`: the turn ended at the agent's usage limit. */
export type QuietTurnEnd = (id: string, out: 'success' | 'failure', ul?: boolean) => boolean

export type SetUserConversationName = StructuredAgentSessionConversationNaming['setUserName']

/** Published only while the chat is still named forName. */
export type StructuredChatNamingFailure = Wire.AgentSessionNamingError & { forName: string }

export type StructuredAgentSessionConversationNaming = {
  publishName: (workspaceId: string, sessionId: string) => void
  activeSessionIds: () => string[]
  failure: (sessionId: string) => StructuredChatNamingFailure | undefined
  /** Full failed naming output; local-only, never published. */
  failureOutput: (sessionId: string) => string | null
  /** Start or join naming; false if the host has no such chat. */
  regenerate: (sessionId: string) => boolean
  /** Saves the user's name for the chat; null when the host has no such chat. `name` is what the
   *  chat is called afterwards, which differs from the request when a legacy alias was refused. */
  setUserName: SetAgentSessionUserName
  /** Applies an automatic provider title unless auto-naming is off, the chat is user-named or a person's bot
   *  Home (its /clear successors included), or a worker owns the name; a bot's other chats take it.
   *  An English-only title never replaces a mainly CJK name, unless it `mayBeUserRename`. */
  setProviderName: (
    sessionId: string,
    name: string,
    options?: { mayBeUserRename?: boolean }
  ) => Promise<boolean>
}

export type AgentSessionHandoverContext = StructuredAgentSessionCommandHandoverContext & {
  admitFreshInput?: inputAdmission.StructuredAgentSessionAdmitHostInput
  continueInput?: inputAdmission.StructuredAgentSessionContinueInput
  acquireAborts?: Pick<StructuredAgentSessionAcquireAborts, 'begin'>
  deliveryOrder?: StructuredAgentSessionDeliveryOrder
  workChanged?: () => void
  /** Tells only the clients waiting for this send's hand-over. */
  handoverBegan?: () => void
  /** Quit has stopped delivery. */
  quitting?: () => boolean
  holdClosedInput?: (id: string, fence: number, cause: UnsentSendHold['cause']) => Promise<void>
  settleEndedInput?: (owner: () => void) => Promise<void>
  /** The journal recorded this send as accepted or rejected. */
  settled?: (clientMessageId: string, refusedModel?: string) => void
  /** A message the agent took: a chat keeps, where it has none saved, the options it ran. */
  recordRanOptions?: ReturnType<StructuredAgentSessionRanRecorder>
  turnContext?: StructuredAgentSessionTurnContext | undefined
  /** Clears record.providerHandoff once the new harness accepts a turn carrying its context. */
  clearProviderHandoff?: () => Promise<void>
  /** Told once, as a picked message is first handed over: its one admission notice. */
  onMessageAdmitted?: (message: AdmittedMessage) => void
  /** Snapshots the workspace before a new top-level turn starts so rewind can restore files. */
  captureTurnBaseline?: (id: string, signal?: AbortSignal, skip?: boolean) => Promise<void>
  /** Re-checks account selection after pre-dispatch waits so a switch moves the send before dispatch. */
  accountRefreshDue?: (signal?: AbortSignal) => Promise<boolean>
}

export type StructuredAgentSessionConversationLifetime = ReturnType<typeof createLifetime>

/** A message a session took, as its host admitted it. */
export type AdmittedMessage = {
  sessionId: string
  workspaceId: string
  /** The send's id; its journal item is `agentJournalSubmissionKey(clientMessageId)`. */
  clientMessageId: string
  body: AgentJournalMessageItem
  /** Sent into the running turn rather than opening one. */
  joinsRunningTurn: boolean
}

export type { StructuredAgentSessionLifetimeContext } from '../termination/structured-agent-session-host-lifetime'
export type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
