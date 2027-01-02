import {
  readAgentSwitchFailure,
  readAttachmentProblem,
  readModelFailureFields,
  type AgentSessionAgentSwitchFailure,
  type AgentSessionAttachmentProblem,
  type AgentSessionCliTooOld
} from './agent-session-failure-details'
import type { AgentSessionAccountKind } from './agent-session-availability'
import {
  readAgentSessionArgumentProblem,
  type AgentSessionArgumentProblem
} from './agent-session-argument-problem'
import {
  readAgentSessionUsageLimit,
  type AgentSessionUsageLimit
} from './agent-session-usage-limit'
import {
  readAgentSessionRequestTimeout,
  type AgentSessionRequestTimeout
} from './agent-session-request-timeout'
import {
  readAgentSessionStartProblem,
  type AgentSessionStartProblem
} from './agent-session-start-problem'
import { wslOfflineField, type AgentSessionWslOfflineField } from './agent-session-wsl-offline'
import { readFailedMcpServer } from './agent-session-mcp-server-failure'
import { STATUS_ROW_ONLY_FAILURE_KINDS } from './agent-session-status-row-failure-kinds'
import { structuralValuesEqualIgnoringUndefined } from '../../collections/structural-value-equality'
import {
  readAgentSessionRefusalReference,
  type AgentSessionRefusalReference
} from './agent-session-wire-refusals'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { isPlainRecord } from '../../validation/plain-record'
// Write typed facts with legacy text/reason sentences that released clients print directly. Set provider detail only at composition; later strings cannot prove authorship.

/** One per situation with its own honest next step; a new one needs copy before it compiles. */
const AGENT_SESSION_FAILURE_KINDS = [
  /** Only an observed exit: the provider stopped while starting. */
  'providerStartFailed',
  'savedConversationMissing',
  'claudeBackgroundSessionOwned',
  /** A start that did not land, with no one to blame: Orca's fault, a failed spawn, a close. */
  'startFailed',
  'notSignedIn',
  /** agy couldn't reach Google to refresh or validate its saved OAuth login. */
  'antigravityAuthUnreachable',
  /** The agent's CLI is not installed where the chat runs: its spawn found no such file. */
  'cliMissing',
  'historyTooLarge',
  'managedAccountEnvOverride',
  'accountSwitchInProgress',
  'managedAccountUnsupported',
  'launchFolderMissing',
  'historyInOtherAccount',
  'claudeAccountFolderMissing',
  'claudeAccountSetupFailed',
  /** Codex's System Default ~/.codex was missing when a shared server would start in it. */
  'codexSystemHomeMissing',
  'agentCommandNotRunnable',
  'runtimeNotInstalled',
  /** AGY lists its available permission modes and omits Auto on this host or account. */
  'autoPermissionUnavailable',
  /** The agent refuses Full access while it runs as root. */
  'fullAccessAsRoot',
  /** A bot's tools would run without its limits: Orca's plugin for the agent is off. */
  'botToolsNeedStatusHooks',
  /** A bot's tools would run without its limits: the agent's shared process kept an older plugin. */
  'botToolsGatewayOutdated',
  /** Orca's own launch preparation on the host failed before any agent process was spawned. */
  'launchPreparationFailed',
  'conversationOpenInTerminal',
  'conversationOpenElsewhere',
  /** Orca's own Codex server never let go of the conversation's file; only its exit does. */
  'conversationHeldByOrcaServer',
  'providerExited',
  'restartFailed',
  'providerRejected',
  'providerUnavailable',
  'providerSafetyStopped',
  'providerResponseFailed',
  'permissionCheckUnavailable',
  'contextFull',
  'pluginInputRequired',
  'modelUnavailable',
  /** The agent had no model when the message reached it; why (selection, sign-in) is unknown. */
  'modelNotSelected',
  'claudeEffortInvalid',
  'attachmentInvalid',
  'attachmentUnreadable',
  'emptyMessage',
  /** One of the agent's own commands that its chats do not run, sent as a whole message. */
  'commandUnavailable',
  'queueFull',
  'writeFailed',
  'cancelled',
  'chatClosed',
  'hostRestarted',
  'notDelivered',
  'unconfirmed',
  /** A conversation command the chat's state refused when its turn to run came. */
  'commandRefused',
  'compactionFailed',
  'compactionUnconfirmed',
  'cancelUnconfirmed',
  /** A Stop naming no turn reached the agent, which ended nothing while the chat read working. */
  'stopRefused',
  /** A Stop Orca could not save: only a refusal says it. */
  'stopFailed',
  /** A background-task Stop the agent answered with the task still running. */
  'backgroundTaskNotStopped',
  'answerUnconfirmed',
  'hostFault',
  /** Orca stopped the agent because its output could not be saved on a full disk. */
  'hostDiskFull',
  /** Orca stopped an agent whose start never finished. */
  'hostStopped',
  /** The provider is retrying a request its API refused; not a failure yet. */
  'providerRetrying',
  /** The account hit one of the agent's usage limits, which ended the turn until it resets. */
  'usageLimitReached',
  /** A child a Stop could not prove gone: its exit is unverifiable. Kept for rows hosts wrote. */
  'previousExitUnverifiable',
  /** The agent could not reopen the chat's saved session, so a fresh one without its memory continues it. */
  'sessionNotRestored',
  'sessionRestoredWithHistory',
  'sessionBackendChanged',
  /** Orca replaced a saved session that may hold an outdated MCP server setup, without trying to
   *  reopen it; a fresh one with the chat's earlier messages continues it. */
  'sessionReplacedForMcpServers',
  /** A queued or sent message could not switch the chat to its picked agent. */
  'agentSwitchFailed'
] as const
export type AgentSessionFailureKind = (typeof AGENT_SESSION_FAILURE_KINDS)[number]

function isAgentSessionFailureKind(value: unknown): value is AgentSessionFailureKind {
  return typeof value === 'string' && AGENT_SESSION_FAILURE_KINDS.some((kind) => kind === value)
}

/** Why a message was not sent. A new failure kind is one of these until listed as status-row only. */
export type SubmissionRejectionKind = Exclude<
  AgentSessionFailureKind,
  (typeof STATUS_ROW_ONLY_FAILURE_KINDS)[number]
>

export function isSubmissionRejectionKind(key: unknown): key is SubmissionRejectionKind {
  return (
    isAgentSessionFailureKind(key) && !STATUS_ROW_ONLY_FAILURE_KINDS.some((kind) => kind === key)
  )
}

/** `person`: written by the provider for whoever reads the chat, shown inline. `log`: a stderr
 *  tail or exit status, shown only behind Details. */
type ProviderDiagnosticAudience = 'person' | 'log'

export type ProviderDiagnostic = {
  text: string
  audience: ProviderDiagnosticAudience
}

/** Bound stderr dumps to the lease exit-reason cap so diagnostics always fit the record. */
export const MAX_PROVIDER_DIAGNOSTIC_CHARS = 512

export type {
  AgentSessionAgentSwitchFailureCause,
  AgentSessionAttachmentProblem,
  AgentSessionAttachmentProblemReason
} from './agent-session-failure-details'

/** What the provider said it is retrying, in its own fields. */
export type AgentSessionProviderRetry = {
  /** The provider's error type, e.g. `rate_limit` or `overloaded`. */
  error?: string
  /** The HTTP status the request failed with. */
  status?: number
  /** The provider's own account of what failed, written for a person: the row's second line. */
  cause?: string
  /** Which retry this is, counted from 1. */
  attempt?: number
  /** The most retries the provider makes before it gives up. */
  maxRetries?: number
}

export const ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND =
  'antigravity-prediction-permission-denied'

export type AgentSessionFailureFact = AgentSessionWslOfflineField & {
  kind: AgentSessionFailureKind
  /** On `notSignedIn`: the agent that was not signed in. */
  agent?: string
  account?: AgentSessionAccountKind
  /** Provider diagnostic, rejected model/plugin identity, or the host error on `launchPreparationFailed`; never Orca's sentence. */
  detail?: ProviderDiagnostic
  /** On `restartFailed` and `startFailed`: the refusal that kept the agent from starting. On
   *  `commandRefused`: the refusal that kept the command from running. */
  refusal?: AgentSessionRefusalReference
  /** On `attachmentInvalid`: which check the attachment failed. */
  attachment?: AgentSessionAttachmentProblem
  /** On `providerRetrying`: why the provider is retrying. */
  retry?: AgentSessionProviderRetry
  /** On `usageLimitReached`: which limit, and when it resets. */
  usageLimit?: AgentSessionUsageLimit
  /** A safe option name from Orca's saved Arguments parser, never an error message. */
  argumentProblem?: AgentSessionArgumentProblem
  /** Host-only proof the provider never received the message: Stop owes stopped history and a refused carrier owes history again. Absence means unknown; clients read kind. */
  neverReachedAgent?: true
  /** The agent's adapter gave a final answer to its start: the same start fails again until something changes. */
  startFinal?: true
  /** On `backgroundTaskNotStopped`: one named task, or every task the Stop reached. */
  backgroundStop?: AgentSessionBackgroundStop
  /** On `startFailed`: the provider request that got no answer before Orca's deadline. */
  requestTimeout?: AgentSessionRequestTimeout
  /** On `startFailed`: the configured MCP server the agent's own start rejection blamed. */
  failedMcpServer?: string
  /** On `startFailed`: why Orca's background service started no agent; `detail` holds only an error code. */
  startProblem?: AgentSessionStartProblem
  /** Provider/model reported by the failed reply itself, independent of later model changes. */
  failedModel?: string
  /** On `modelUnavailable`: the first agent release that can use what was refused, when the
   *  running agent reported an older one. A fixed capability boundary, never the installed version. */
  agentUpdate?: string
  /** On `modelUnavailable`: the agent said it has no such model. Absent, the model may still work. */
  modelConfirmedGone?: true
  /** On `modelUnavailable`: the agent refused the model because its CLI is too old. */
  cliTooOld?: AgentSessionCliTooOld
  /** On `agentSwitchFailed`: the target agent and why the switch could not run. */
  agentSwitch?: AgentSessionAgentSwitchFailure
  /** On `providerRejected`: classified before truncation as Google's exact 403 prediction denial. */
  predictionPermissionDenied?: true
  /** On `providerResponseFailed`: the login works, but its account has no plan the agent may use. */
  noSubscription?: true
}

type AgentSessionBackgroundStop = 'task' | 'all'

/** Persisted kinds may be newer; place them only through readAgentSessionFailureFact or the rejection classifier. */
export type UnreadAgentSessionFailureFact = { kind: string }

/** A fact a rejected message may carry. */
export type SubmissionRejectionFact = AgentSessionFailureFact & { kind: SubmissionRejectionKind }

export function isSubmissionRejectionFact(
  fact: AgentSessionFailureFact
): fact is SubmissionRejectionFact {
  return isSubmissionRejectionKind(fact.kind)
}

export function providerDiagnostic(
  text: string,
  audience: ProviderDiagnosticAudience
): ProviderDiagnostic | undefined {
  const bounded = sliceAtCodeUnitLimit(text.trim(), MAX_PROVIDER_DIAGNOSTIC_CHARS).trim()
  return bounded ? { text: bounded, audience } : undefined
}

// A bounded provider/model identifier, never a URL, query string or free-form diagnostic.
function isFailedModel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 160 &&
    /^[\p{L}\p{N}_.-]+\/[\p{L}\p{N}_.:+-]+(?:\/[\p{L}\p{N}_.:+-]+)*$/u.test(value)
  )
}

const MAX_FAILURE_AGENT_CHARS = 128

function readFailureAgent(value: unknown): string | undefined {
  const agent = typeof value === 'string' ? value.trim() : ''
  return agent && agent.length <= MAX_FAILURE_AGENT_CHARS && !/\p{Cc}/u.test(agent)
    ? agent
    : undefined
}

export function agentSessionFailureFact<TKind extends AgentSessionFailureKind>(
  kind: TKind,
  extra: Omit<AgentSessionFailureFact, 'kind' | 'usageLimit'> & { usageLimit?: unknown } = {}
): AgentSessionFailureFact & { kind: TKind } {
  // Re-bounded here, so no writer can store more than the cap however it built the detail.
  const detail = extra.detail
    ? providerDiagnostic(extra.detail.text, extra.detail.audience)
    : undefined
  const usageLimit = readAgentSessionUsageLimit(extra.usageLimit)
  const agent = kind === 'notSignedIn' ? readFailureAgent(extra.agent) : undefined
  return {
    kind,
    ...(agent ? { agent } : {}),
    ...(extra.account ? { account: extra.account } : {}),
    ...(detail ? { detail } : {}),
    ...(extra.refusal ? { refusal: extra.refusal } : {}),
    ...(extra.attachment ? { attachment: extra.attachment } : {}),
    ...(extra.retry ? { retry: extra.retry } : {}),
    ...(usageLimit ? { usageLimit } : {}),
    ...(extra.argumentProblem ? { argumentProblem: extra.argumentProblem } : {}),
    ...wslOfflineField(extra),
    ...(extra.neverReachedAgent ? { neverReachedAgent: true as const } : {}),
    ...(extra.startFinal ? { startFinal: true as const } : {}),
    ...(extra.backgroundStop ? { backgroundStop: extra.backgroundStop } : {}),
    ...(extra.requestTimeout ? { requestTimeout: extra.requestTimeout } : {}),
    ...(kind === 'startFailed' && extra.failedMcpServer
      ? { failedMcpServer: extra.failedMcpServer }
      : {}),
    ...(kind === 'startFailed' && extra.startProblem ? { startProblem: extra.startProblem } : {}),
    ...((kind === 'providerResponseFailed' || kind === 'notSignedIn') &&
    isFailedModel(extra.failedModel)
      ? { failedModel: extra.failedModel }
      : {}),
    ...(kind === 'modelUnavailable' ? readModelFailureFields(extra) : {}),
    ...(extra.agentSwitch ? { agentSwitch: extra.agentSwitch } : {}),
    ...(kind === 'providerRejected' && extra.predictionPermissionDenied === true
      ? { predictionPermissionDenied: true as const }
      : {}),
    ...(kind === 'providerResponseFailed' && extra.noSubscription === true
      ? { noSubscription: true as const }
      : {})
  }
}

/** The account can't run a turn until something changes on it: a sign-in, or its plan. */
export const failureRefusesLogin = (fact: AgentSessionFailureFact | undefined): boolean =>
  fact?.kind === 'notSignedIn' || fact?.noSubscription === true

function isProviderDiagnostic(value: unknown): value is ProviderDiagnostic {
  return (
    isPlainRecord(value) &&
    typeof value.text === 'string' &&
    (value.audience === 'person' || value.audience === 'log')
  )
}

/** A retry as a reader meets it; undefined when it names no field. */
export function readProviderRetry(value: unknown): AgentSessionProviderRetry | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const error =
    typeof value.error === 'string' && value.error.trim() ? value.error.trim() : undefined
  const status = positiveInteger(value.status)
  const cause =
    typeof value.cause === 'string' ? providerDiagnostic(value.cause, 'person')?.text : undefined
  const attempt = positiveInteger(value.attempt)
  // A maximum bounds a retry; alone, or below the retry it bounds, it says nothing.
  const max = positiveInteger(value.maxRetries)
  const maxRetries = attempt && max && max >= attempt ? max : undefined
  return error || status || cause || attempt
    ? {
        ...(error ? { error } : {}),
        ...(status ? { status } : {}),
        ...(cause ? { cause } : {}),
        ...(attempt ? { attempt } : {}),
        ...(maxRetries ? { maxRetries } : {})
      }
    : undefined
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/** Return undefined for unplaceable/newer facts so readers use their no-fact fallback. */
export function readAgentSessionFailureFact(value: unknown): AgentSessionFailureFact | undefined {
  if (!isPlainRecord(value) || !isAgentSessionFailureKind(value.kind)) {
    return undefined
  }
  const refusal = readAgentSessionRefusalReference(value.refusal)
  const attachment = readAttachmentProblem(value.attachment)
  const retry = readProviderRetry(value.retry)
  const argumentProblem = readAgentSessionArgumentProblem(value.argumentProblem)
  const requestTimeout = readAgentSessionRequestTimeout(value.requestTimeout)
  const agentSwitch = readAgentSwitchFailure(value.agentSwitch)
  const agent = readFailureAgent(value.agent)
  return agentSessionFailureFact(value.kind, {
    ...(agent ? { agent } : {}),
    ...(value.account === 'managed' || value.account === 'system'
      ? { account: value.account }
      : {}),
    ...(isProviderDiagnostic(value.detail) ? { detail: value.detail } : {}),
    ...(refusal ? { refusal } : {}),
    ...(attachment ? { attachment } : {}),
    ...(retry ? { retry } : {}),
    usageLimit: value.usageLimit,
    ...(argumentProblem ? { argumentProblem } : {}),
    ...wslOfflineField(value),
    ...(value.neverReachedAgent === true ? { neverReachedAgent: true as const } : {}),
    ...(value.startFinal === true ? { startFinal: true as const } : {}),
    ...(value.backgroundStop === 'task' || value.backgroundStop === 'all'
      ? { backgroundStop: value.backgroundStop }
      : {}),
    ...(requestTimeout ? { requestTimeout } : {}),
    failedMcpServer: readFailedMcpServer(value.failedMcpServer),
    startProblem: readAgentSessionStartProblem(value.startProblem),
    failedModel: typeof value.failedModel === 'string' ? value.failedModel : undefined,
    ...readModelFailureFields(value),
    ...(agentSwitch ? { agentSwitch } : {}),
    ...(value.kind === 'providerRejected' && value.predictionPermissionDenied === true
      ? { predictionPermissionDenied: true as const }
      : {}),
    ...(value.noSubscription === true ? { noSubscription: true as const } : {})
  })
}

/** Reword only fully understood facts; dropped/newer details may change the advice, so otherwise keep the host sentence. */
export function readWholeAgentSessionFailureFact(
  value: unknown
): AgentSessionFailureFact | undefined {
  const fact = readAgentSessionFailureFact(value)
  return fact && structuralValuesEqualIgnoringUndefined(fact, value) ? fact : undefined
}

/** Read provider-authored diagnostics through cause chains retained by wrappers such as acquisition errors. */
export function providerDiagnosticOf(error: unknown): ProviderDiagnostic | undefined {
  return providerDiagnosticWithin(error, 0)
}

// One depth bound across `cause` and aggregated errors, so an error that contains itself ends.
function providerDiagnosticWithin(error: unknown, start: number): ProviderDiagnostic | undefined {
  let current: unknown = error
  for (let depth = start; depth < 6 && current instanceof Error; depth += 1) {
    if ('providerDiagnostic' in current && isProviderDiagnostic(current.providerDiagnostic)) {
      return current.providerDiagnostic
    }
    if (current instanceof AggregateError) {
      for (const inner of current.errors) {
        const found = providerDiagnosticWithin(inner, depth + 1)
        if (found) {
          return found
        }
      }
    }
    current = current.cause
  }
  return undefined
}

/** Attaches the provider's words to the error Orca built around them. */
export function withProviderDiagnostic<TError extends Error>(
  error: TError,
  diagnostic: ProviderDiagnostic | undefined
): TError {
  return diagnostic ? Object.assign(error, { providerDiagnostic: diagnostic }) : error
}
