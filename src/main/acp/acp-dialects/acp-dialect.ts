import type { AgentSessionHostStatusPresentation } from '../../../shared/agent-session/view/agent-session-host-status-rows'
import type { AgentSessionAccountKind } from '../../../shared/agent-session/failures/agent-session-availability'
import type {
  AgentSessionContextUsage,
  AgentSessionContextUsed
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentSessionUsageLimit } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import type { ResetContinueNoResetReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type { AgentSessionProviderRetry } from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionOptionChoice } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionInteractionMode } from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import type { AgentJournalPlanApprovalSubject } from '../../../shared/agent-session/journal/agent-session-journal-approval-subject'
import type {
  AgentJournalThreadGoal,
  AgentJournalToolCallItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPromptResponse } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type {
  NativeChatBackgroundTaskBlock,
  NativeChatSubagentState
} from '../../../shared/native-chat/native-chat-types'
import type { ProviderTimelineRequestBody } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { AcpIdleWorkChange } from '../timeline/acp-idle-work'
import { isAcpSessionBusyError, type AcpAgentError } from '../transport/acp-errors'
import type { AcpProtocolDialect } from '../protocol/acp-session-runtime-options'
import { OMP_CONTEXT_REPORT } from './omp-context-report'
import type { AcpHiddenCommands } from './acp-context-report-dialect'
import type { AcpModelCommandReply } from './acp-model-command-dialect'
import type { AcpSessionSteering } from './acp-steering-dialect'
import type { AcpUpdateNormalization } from './acp-update-normalization-dialect'
import type { AcpAgentTaskKill, AcpBackgroundTaskStop } from './acp-background-task-kill-dialect'
import type {
  StructuredAgentListedSelection,
  StructuredAgentSwitchedEffort
} from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type {
  AvailableCommand,
  CompactionUpdate,
  InitializeResponse,
  ModelInfo,
  SessionModelState,
  SessionConfigOption,
  SessionNotification,
  SessionUpdate,
  ToolCallUpdate
} from '../generated/acp-protocol.generated'
import type { AgentSessionCompactionTokens } from '../../../shared/agent-session/conversation-context/agent-session-compaction'
import {
  genericAcpSubagentNotification,
  genericToolSubagents,
  ORCA_CHILD_SESSION_CAPABILITY
} from './generic-subagents'

export const pendingAcpResolution = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
} as const

export type AcpAdvertisedEfforts = Pick<
  AgentSessionModelOption,
  | 'efforts'
  | 'chatEfforts'
  | 'effortsKnown'
  | 'defaultEffort'
  | 'declaredDefaultEffort'
  | 'levelVariants'
>

type AcpListedModel = { id: string; label: string; description?: string }
export type AcpListedModelChoice = AcpListedModel & { levelVariants?: true }

export type AcpModelVariantFamilies = {
  collapseChoices(models: readonly AcpListedModelChoice[]): AcpListedModelChoice[]
  splitCurrent(
    modelId: string,
    rawModels: readonly AcpListedModelChoice[]
  ): { model: string; effort: string } | null
  resolveModelId(
    family: string,
    effort: string | undefined,
    rawModels: readonly AcpListedModelChoice[],
    currentRawModel?: string
  ): string | null
  efforts(
    family: string,
    rawModels: readonly AcpListedModelChoice[]
  ): AcpAdvertisedEfforts | undefined
  /** Pre-indexes variant efforts for all families in one pass when building a model menu. */
  effortsByFamily?(
    rawModels: readonly AcpListedModelChoice[]
  ): ReadonlyMap<string, AcpAdvertisedEfforts>
}

export type AcpRequestPresentation = {
  body: ProviderTimelineRequestBody
  reply(response: AgentSessionPromptResponse | null): unknown
  /** A URL request the agent may later report finished with `elicitation/complete`. */
  elicitationId?: string
}

export type AcpRequestSettlement = { reply: unknown; plan?: string }

export type AcpBackgroundTaskUpdate = Pick<NativeChatBackgroundTaskBlock, 'taskId' | 'state'> &
  Partial<Omit<NativeChatBackgroundTaskBlock, 'type' | 'taskId' | 'state'>> & {
    fallbackLabel?: string
    fallbackKind?: NativeChatBackgroundTaskBlock['kind']
    /** Ambiguous terminal reports apply only to tasks already tracked. */
    knownOnly?: true
    /** Pinned from a receipt whose agent reports no per-task completion; settled on reactive wake. */
    wakePinned?: true
    /** OS process id for a wake-pinned command so turn end can settle exited local processes. */
    pid?: number
  }

/** Omitted fields leave existing subagent state unchanged. */
export type AcpSubagentUpdate = {
  id: string
  state?: NativeChatSubagentState
  label?: string
  tokens?: number
  /** Spawning provider turn. */
  turn?: string
  result?: string
  /** Why a failed subagent failed. */
  error?: string
  /** A completed subagent's final message, unlike `result` never posted as a reply row. */
  reply?: string
  /** Ambiguous task reports apply only to known subagents. */
  knownOnly?: true
  /** The provider started this subagent again; reopens it after an ending. */
  restart?: true
  /** The subagent that spawned this one; absent for the main agent's. */
  ownerId?: string
  /** Tool-call subagents cannot be stopped via child-session close. */
  stoppable?: false
}

/** A subagent's own report, relayed on its root session; it never opens or ends the root's turns. */
export type AcpChildSessionReport = {
  rootSessionId: string
  agentId: string
  /** Set for a child of another child. */
  parentAgentId?: string
  label?: string
  state?: NativeChatSubagentState
  tokens?: number
  /** The child began an execution. */
  started?: true
  /** Why a failed child failed. */
  error?: string
  /** Tool-only child update from the root stream; attribute rows without opening live child-work state. */
  updateOnly?: true
  update?: SessionNotification
}

/** The agent's own goal as it reported it; null means cleared. */
export type AcpThreadGoalReport = {
  goal:
    | ({ id: string } & Pick<
        AgentJournalThreadGoal,
        'objective' | 'status' | 'tokenBudget' | 'tokensUsed' | 'timeUsedSeconds'
      >)
    | null
}

export type AcpDialectNotification =
  | { disposition: 'ignore' }
  | {
      disposition: 'map'
      turn?: string
      replay?: boolean
      at?: number
      started?: boolean
      end?: Omit<AcpTurnEnding, 'at' | 'notSignedIn'>
      failureDetail?: string
      /** Replaces the update that reported it. */
      failure?: AcpReportedFailure
      /** Failure came from an assistant reply chunk; hold until turn end and flush as text if more turn output follows. */
      provisionalFailure?: true
      /** A held provisional failure fails the turn only when the prompt fails; any other end
       *  flushes it as text. */
      commitOnlyOnFailure?: true
      usage?: AgentSessionContextUsage
      /** A model response completed; see `usageAwaitsResponse`. */
      responded?: true
      /** Used count from a completed response's billing; applies only while the session has never
       *  reported `usage.used`. */
      billedUsed?: AgentSessionContextUsed
      backgroundTasks?: AcpBackgroundTaskUpdate[]
      subagents?: AcpSubagentUpdate[]
      child?: AcpChildSessionReport
      threadGoal?: AcpThreadGoalReport
      /** A background /compact's late report: it joins that settled command. */
      compactionReport?: true
      /** Reports work that already ended, so it starts no agent turn. */
      opensWakeTurn?: false
    }

/** Hook denial completes the turn rather than recording a user Stop. */
export type AcpHookBlock = { reason?: string }

export type AcpTurnEnding = {
  stopReason: string
  at: number
  durationMs?: number
  failureDetail?: string
  /** The agent's own failure line, verbatim, kept under Details when `failureDetail` is a shorter
   *  sentence drawn from it. */
  failureFrame?: string
  notSignedIn?: boolean
  /** The agent had no model for the prompt; why (selection or sign-in) is unknown. */
  modelNotSelected?: boolean
  usageLimit?: AgentSessionUsageLimit
  readUsageLimitReset?: true
  /** Structured error data shows the model provider failed; runtime only. */
  providerFailure?: boolean
  /** Exact 403 PERMISSION_DENIED on aiplatform.endpoints.predict, marked before frame truncation. */
  predictionPermissionDenied?: true
  hookBlock?: AcpHookBlock
  /** Orca asked the agent to stop this prompt, whatever reason it then gave, and why. */
  cancel?: AcpPromptCancel
  /** The concurrent steer opening synchronously after this turn yields, keeping live tasks in the dock. */
  nextTurn?: string
}

type AcpReportedFailure = Omit<
  AcpTurnEnding,
  'at' | 'durationMs' | 'modelNotSelected' | 'hookBlock' | 'cancel' | 'nextTurn'
>

/** Why Orca cancelled a prompt: a Stop, to take a newer message, or a session close. */
export type AcpPromptCancel = 'stop' | 'steer' | 'close'

/** Result of probing a saved model through the agent's model command on a replacement session. */
type AcpSavedModelProbeResult = AcpModelCommandReply | 'inconclusive'

export type AcpSavedModelProbe = (selector: string) => Promise<AcpSavedModelProbeResult | undefined>

/** Undefined means a normally ended /compact succeeded. */
export type AcpCompactionReply = { outcome: 'skipped' | 'failed'; detail: string }

/** A listed chat model and the choices a CLI model id encodes for it. */
export type AcpListedChatModel = {
  model: string
  effort?: string
  fastMode: 'true' | 'false'
  thinking: 'true' | 'false'
}

type AcpDialectBase = AcpHiddenCommands & AcpProtocolDialect & AcpUpdateNormalization

/** Hooks interpret extensions; lifecycle and row identity stay shared. */
export type AcpDialect = AcpDialectBase & {
  /** Session steering can join a prompt without cancelling it. */
  sessionSteering?: AcpSessionSteering
  /** Dedicated permission config selector when separate from `mode` (e.g. Copilot's `permissions`/`allow_all`). */
  permissionConfig?: { readonly category: string; readonly defaultId: string }
  /** Effort replaces part of the native composite model selection. */
  effortChangesModel?: true
  /** Until its first model write, a new or loaded session can report another chat's last pick. */
  pinInitialModel?: true
  /** The reported model can differ from execution until a native setter confirms it. */
  requiresModelWrite?: true
  /** An open that lists no models cannot run a prompt. */
  needsModelList?: true
  /** User-facing detail when `needsModelList` rejects an open with no models. */
  emptyModelListMessage?: string
  /** Model listing switches models to learn each one's effort menu: every model, or only demanded ones. */
  probesModelEfforts?: 'eager' | 'on-demand'
  /** Reversible mapping between DSH-like empty wire effort values and Orca's nonempty option ids. */
  wireEffortValue?: { toOrca(value: string): string; toWire(value: string): string }
  subagentStop?: {
    /** Probe without a target to establish support without cancelling a child. */
    probe: { method: string; params: unknown }
    recognizesProbeError(error: AcpAgentError): boolean
    request(sessionId: string, id: string): { method: string; params: unknown }
    response(value: unknown, id: string): { cancelled: boolean; state?: NativeChatSubagentState }
  }
  /** Subagents are child sessions that `session/close` interrupts; a user's Stop also ends them. */
  childSessionStop?: { supported(initialized: InitializeResponse): boolean }
  backgroundTaskStop?: AcpBackgroundTaskStop
  injectedPromptIdentity?: true
  /** A second `session/prompt` sent while one runs steers it in place without `session/cancel`;
   *  requires the agent to reply to the active prompt before emitting the steered prompt's updates. */
  promptSteers?: true
  /** An advertised /steer command answers independently of the running prompt. */
  steerCommand?: { receipt: (text: string) => string }
  /** Calls still running at a prompt's end were backgrounded, and the agent later resumes work
   *  unprompted to report them; that work arrives with no open turn. */
  reactiveWakeups?: true
  /** Sends each message whole once its model step ends, so a slow step stays silent throughout. */
  sendsWholeMessages?: true
  /** Runs a new prompt before the next round it starts by itself, so messages need not wait for its
   *  own work to end. */
  takesPromptsBetweenRounds?: true
  /** `tool` only waits for new input, which the agent takes from Orca once its prompt is cancelled.
   *  Only for agents whose running prompt takes no further messages.
   *  `ownRoundTools` set up rounds the agent starts by itself, which that cancel would stop. */
  inputWait?: { tool: string; ownRoundTools: readonly string[] }
  /** Settle unconfirmed wake-pinned background tasks when a reactive wake turn ends. */
  wakeSettlesBackgroundTasks?: true
  /** A call that outlives its turn never sends a final status, so its task is wake-pinned. */
  detachedCallsReportNoEnd?: true
  /** The agent sends `usage_update` only when a turn ends, so one ends the turn it began itself. */
  usageEndsAgentTurn?: true
  /** Each model step ends with `usage_update` before any tool calls it requested; a later step in
   *  the same prompt after a visible reply with no tool call marks an in-turn wakeup boundary. */
  usageEndsModelStep?: true
  /** A non-empty `plan` after a visible reply with no intervening tool call is a todo reminder
   *  sending the agent back to work, so it marks an in-turn reply boundary (OMP). */
  planEndsReply?: true
  /** The used count omits the system prompt until the session's first model response, so it is
   *  held back until one completes. */
  usageAwaitsResponse?: true
  /** An `in_progress` execute call still open when a later model step starts in the same turn
   *  was handed off to a background task while `session/prompt` remains open. */
  inTurnBackgroundExecute?: true
  /** Open calls that start asynchronously and can keep running after a non-cancel turn failure. */
  canOutliveFailedTurn?: (call: { name: string }) => boolean
  /** False for calls that cannot detach: one left open at a normal turn end gets no task. */
  canOutliveTurn?: (call: { name: string }) => boolean
  /** Resumes with its own explicit turn on background exit (guarded by Orca's fallback wake). */
  wakesOnBackgroundExit?: true
  /** Older releases than `version` run, but the chat warns with `notice`. */
  outdatedBelow?: { version: string; notice: AgentSessionHostStatusPresentation }
  /** A diff with no old text is a file the call created; others also omit it for edits. */
  diffNullOldTextIsNewFile?: true
  /** The call's own input already shows its edits, so its `diffCount` diff items would show each file twice. */
  diffRepeatsCall?(call: AgentJournalToolCallItem, diffCount: number): boolean
  toolName?(update: ToolCallUpdate): string | undefined
  /** The plan a permission request asks to approve; its card shows the plan instead of a tool call. */
  planApproval?(toolCall: ToolCallUpdate): AgentJournalPlanApprovalSubject | undefined
  toolBackgroundTasks?(
    update: ToolCallUpdate,
    tool: AgentJournalToolCallItem,
    at?: number
  ): AcpBackgroundTaskUpdate[]
  /** A completed receipt that still runs in the background: its background id (and optional pid), or false. */
  toolReceiptRunning?(update: ToolCallUpdate): { taskId: string; pid?: number } | false
  agentTaskKill?: AcpAgentTaskKill
  toolSubagents?(
    update: ToolCallUpdate,
    tool: AgentJournalToolCallItem,
    context?: { pending?: boolean; rememberedSubagentId?: string }
  ): AcpSubagentUpdate[]
  /** Background work whose completion may go unreported after a turn ends (gates idle stop only). */
  toolIdleWork?(
    update: ToolCallUpdate,
    tool?: AgentJournalToolCallItem
  ): AcpIdleWorkChange | undefined
  /** Whether a tool update belongs to a running or settled async background job rather than
   *  blocking foreground work. */
  toolBackgroundState?(update: ToolCallUpdate): 'running' | 'settled' | undefined
  /** A child-session notice supplies only its outcome; the translator owns membership and replay. */
  subagentSessionEnd?(method: string, params: unknown): 'completed' | 'stopped' | undefined
  /** Child conversation id encoded in a root-stream toolCallId, when the tool belongs to a subagent. */
  toolCallAgentId?(sessionId: string, toolCallId: string): string | undefined
  notification?(method: string, params: unknown, at: number): AcpDialectNotification | undefined
  /** Completion of an independent text task, apart from interactive turn projection. */
  textTaskCompletion?(
    method: string,
    params: unknown
  ): { sessionId: string; promptId: string; stopReason: string } | undefined
  contextWindow?(models: unknown): number | undefined
  /** Maps a reported model window to the one the agent works within under this launch. */
  workingContextWindow?(
    launch: Pick<ProviderProcessLaunch, 'env' | 'envToDelete'>,
    currentModel: () => string | undefined
  ): (reported: number) => number
  modelEfforts?(model: ModelInfo, hasModelOption: boolean): AcpAdvertisedEfforts | undefined
  /** Efforts of listed model families that `models` advertises only as per-effort variants, and of
   *  `modelOption` choices that group those variants. */
  familyEfforts?(
    models: readonly ModelInfo[],
    modelOption: Extract<SessionConfigOption, { type: 'select' }> | null
  ): ReadonlyMap<string, AcpAdvertisedEfforts>
  /** Flat per-effort model ids on the ACP model select that collapse into a model family + effort. */
  modelVariantFamilies?: AcpModelVariantFamilies
  /** A saved model id the chat lists as another row and effort, e.g. a family's level id. */
  listedSelection?: StructuredAgentListedSelection
  switchedEffort?: StructuredAgentSwitchedEffort
  /** Native thinking choices remain valid across models; the agent clamps unsupported levels. */
  clampsUnlistedEffort?: true
  /** Requests that name no session; they belong to the chat's own. */
  sessionlessRequests?: readonly string[]
  /** Claimed permission requests are never auto-approved. */
  request?(method: string, params: unknown): AcpRequestPresentation | undefined
  /** The agent abandons this request, without `$/cancel_request`, once the prompt that raised it ends. */
  requestEndsWithPrompt?(method: string, params: unknown): boolean
  /** The agent's own notification that a URL request it raised finished, carrying `elicitationId`. */
  elicitationComplete?(method: string): boolean
  settleRequest?(method: string, params: unknown): AcpRequestSettlement | undefined
  /** Requests `settleRequest` always answers alike, by method: a kept agent's daemon answers these
   *  while no app is attached, so its work never waits on one. */
  detachedReplies?: Readonly<Record<string, unknown>>
  /** A retry of a failed model call this update announces; null when the agent says retrying is over. */
  providerRetry?(update: SessionUpdate): AgentSessionProviderRetry | null | undefined
  promptErrorDetail?(error: AcpAgentError): string | undefined
  promptFailure?(error: AcpAgentError, at: number): AcpReportedFailure | undefined
  /** Asked once on the same connection when a usage limit names no reset. */
  usageLimitReset?: {
    method: string
    read(reply: unknown, now: number): AgentSessionUsageLimit | ResetContinueNoResetReason
  }
  authenticationRequired?(error: AcpAgentError): boolean
  /** The configured MCP server this start rejection names as why the session could not start. */
  startupMcpServerFailure?(error: AcpAgentError): string | undefined
  /** The agent dropped this session; only a new child can reopen it. */
  sessionLost?(error: AcpAgentError, sessionId: string): boolean
  /** A mapped failure notice says the agent dropped this session, though its prompt ends normally. */
  sessionLostNotice?(notice: string): boolean
  /** This session loss proves the saved provider session cannot take another prompt; `resumed` says
   *  whether it had been reopened. */
  replacesPoisonedSession?(error: Error, resumed: boolean): boolean
  /** Some failed turns only make the conversation unusable if it was resumed. */
  sessionLossNeedsResume?(error: Error): boolean
  /** Rejects a config-option value the agent reported (e.g. an internal display enum); returns reason. */
  invalidOptionValue?(key: string, value: string): string | undefined
  /** Model rejection that may come from a degraded startup model list and warrants one fresh process. */
  staleModelOptionError?(error: AcpAgentError, value: string): boolean
  /** The agent refused a model write as unknown; its list may be incomplete, so the model may still exist. */
  unknownModelOption?(error: AcpAgentError): boolean
  /** The agent refused to reopen this session from `cwd` because it keeps it in another folder. */
  sessionInOtherFolder?(error: AcpAgentError, sessionId: string, cwd: string): boolean
  /** Reopen refusal (such as an already-active session) that must fail instead of starting a replacement chat. */
  reopenRefusedKeepSession?(error: AcpAgentError): boolean
  /** Why the saved model a reopen refusal names may work again, so the chat keeps its saved session;
   *  undefined lets the replacement session, which listed these models, stand. */
  savedModelMayReturn?(
    error: AcpAgentError,
    listedModelIds: readonly string[],
    pickedModel: string | undefined,
    probe?: AcpSavedModelProbe
  ): 'keep' | 'signedOut' | undefined | Promise<'keep' | 'signedOut' | undefined>
  /** Reopening moves a session into the folder it is reopened from, so reopen it where it is listed. */
  reopenMovesSession?: true
  /** A permission-mode write refused only because the session is mid-turn; it applies once idle. */
  modeChangeBusy?(error: AcpAgentError): boolean
  /** Loading an external session must not raise its permission level. */
  keepStricterAdoptedMode?: true
  hookBlock?(meta: unknown): AcpHookBlock | undefined
  /** Context the agent reports in the prompt result's `_meta`. */
  promptUsage?(meta: unknown, at: number): AgentSessionContextUsage | undefined
  failedTurnText?(stopReason: string): string
  compactionReply?(text: string): AcpCompactionReply | undefined
  /** Context tokens before and after a compaction, as its reply states them. */
  compactionReplyTokens?(reply: string): AgentSessionCompactionTokens | undefined
  /** Usage reported during a compaction (its `usage_update` or the dialect's own count) is not the
   *  compacted context's. */
  compactionUsageIsStale?: true
  /** The agent's own compaction report, read as the standard `compaction_update`. */
  compactionUpdate?(update: SessionUpdate): CompactionUpdate | undefined
  /** An agent may lack /compact and pass it to the model: a reported command list must name it, and
   *  a text reply without a completion report leaves the compaction unconfirmed. */
  compactCommandIsOptional?: true
  /** The agent's own command for /compact. */
  compactCommand?: string
  /** Orca's catalog ids (the agent CLI's) its chat server names differently, as the server's ids. */
  chatModelIds?: ReadonlyMap<string, string>
  /** The CLI's `model#variant` is `model/variant` on the chat server's model option. */
  chatModelSplitsVariant?: true
  /** Resolves a CLI model id or name the chat server does not list to a listed model plus its
   *  effort, thinking and Fast; null if none. */
  unlistedChatModel?(
    value: string,
    listed: readonly { id: string; label: string }[]
  ): AcpListedChatModel | null
  /** CLI efforts some of the chat server's models spell differently, as those models' ids. */
  chatEffortIds?: ReadonlyMap<string, string>
  /** The agent reads a mentioned file only from a resource link, not from `@path` text. */
  linksFileMentions?: true
  /** The agent runs slash commands named mid-prompt; this escapes them in context Orca prepends to
   *  a message or quotes in it (not the person's own words) and in the whole naming turn. */
  escapeContextCommands?(text: string): string
  /** The agent joins a prompt's text blocks with nothing between them, so Orca ends each one that
   *  another follows with a break. */
  gluesTextBlocks?: true
  /** The agent advertises image prompts but drops image blocks, so images go as file references. */
  dropsPromptImages?: true
  /** Hide these lowercase commands, matched case-insensitively, and reject command-only prompts
   *  naming them before dispatch. */
  withheldCommands?: readonly string[]
  /** Which sign-in a not-signed-in chat needs; absent is the agent's usual one. */
  signInAccount?: AgentSessionAccountKind
  /** A session row's own description when the row is one of the agent's skills; null for a command. */
  skillDescription?(command: AvailableCommand): string | null
  /** Which session rows are the agent's own built-ins, given this process's initialize response. */
  builtinCommands?(
    initialized: InitializeResponse
  ): (command: AvailableCommand, reported: readonly AvailableCommand[]) => boolean
  /** This agent's fast parameter, mapped to Orca's fast mode toggle. */
  fastConfigId?: string
  /** This agent's on/off thinking parameter, written only for a CLI model id that names it. */
  thinkingConfigId?: string
  /** This agent's context window select, listed only for a model with more than one size. */
  contextWindowConfigId?: string
  /** Context sizes the agent lists in each model's `_meta` and takes back with the model write. */
  contextWindows?: {
    /** Undefined for a model with no choice; `picked` is absent while the model runs its own size. */
    read(model: ModelInfo): AcpModelContextWindows | undefined
    meta(size: string): NonNullable<ModelInfo['_meta']>
    /** The session's models after the agent's own notice about their sizes; undefined for any other. */
    update(
      state: SessionModelState,
      sessionId: string,
      method: string,
      params: unknown
    ): SessionModelState | undefined
  }
  /** This agent's mode values, mapped to Orca's Build/Plan interaction mode. */
  interactionModes?: Readonly<Record<AgentSessionInteractionMode, string> & { useSetMode?: true }>
  /** Translate ACP `plan`, `plan_update` and `plan_removed` into structured task lists. */
  structuredPlanTasks?: true
}

export type AcpModelContextWindows = {
  sizes: AgentSessionOptionChoice[]
  defaultSize?: string
  picked?: string
}

export type AcpChildStops = { subagents: boolean; backgroundTasks: boolean }

const GENERIC_SKILL_SCOPES = new Set<unknown>([
  'local',
  'repo',
  'user',
  'server',
  'bundled',
  'plugin',
  'project',
  'global'
])
const SKILL_FILE_PATH = /(?:^|[\\/])SKILL\.md$/i

export const GENERIC_ACP_DIALECT: AcpDialect = {
  clientCapabilities: {
    elicitation: { form: {} },
    _meta: { [ORCA_CHILD_SESSION_CAPABILITY]: true }
  },
  childSessionStop: {
    supported: (initialized) => initialized.agentCapabilities?.sessionCapabilities?.close != null
  },
  promptBusy: isAcpSessionBusyError,
  modeChangeBusy: isAcpSessionBusyError,
  notification: (method, params) => genericAcpSubagentNotification(method, params),
  advertisedContextReport: {
    command: OMP_CONTEXT_REPORT,
    enabled(commands) {
      // A command with the same name might stream its answer or send the prompt to a model.
      const matches = commands.filter(({ name }) => name === OMP_CONTEXT_REPORT.name)
      return matches.length === 1 && matches[0]?._meta?.['orca/context-report'] === 'omp-v1'
    }
  },
  skillDescription: ({ name, description, _meta }) => {
    const isSkill =
      (name.startsWith('skill:') && name.length > 'skill:'.length) ||
      _meta?.type === 'skill' ||
      (GENERIC_SKILL_SCOPES.has(_meta?.scope) &&
        typeof _meta?.path === 'string' &&
        SKILL_FILE_PATH.test(_meta.path.trim()))
    return isSkill ? (description ?? '') : null
  },
  toolSubagents: genericToolSubagents
}
