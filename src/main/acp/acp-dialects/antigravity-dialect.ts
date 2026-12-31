import { z } from 'zod'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  ANTIGRAVITY_VERIFICATION_REQUIRED,
  isAntigravityVerificationNotice
} from '../../../shared/agent-accounts/antigravity/antigravity-account-verification'
import { toolCallHasSideEffects } from '#shared/agent-session/requests/tool-call-side-effects'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { AcpAgentError, acpErrorDataWords } from '../transport/acp-errors'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import { acpPermissionPresentation } from '../requests/acp-timeline-requests'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpDialect, AcpRequestPresentation } from './acp-dialect'
import {
  antigravityQuestionForm,
  antigravityQuestionRequest
} from './antigravity-question-requests'
import { acpReplyNoticeFailure } from './acp-reply-notice-failure'
import { antigravityChildToolAgentId, antigravityChildUpdate } from './antigravity-child-sessions'
import { antigravityContextWindow } from './antigravity-context-window'
import { ANTIGRAVITY_AGENT_TASK_KILL } from './antigravity-task-kill'
import {
  ANTIGRAVITY_LOST_MODELS_MESSAGE,
  antigravityExecutorErrorWords,
  antigravityPredictionDeniedPromptWords,
  antigravityVerificationPromptWords,
  isAntigravityMediaBudgetError,
  isAntigravityMissingPlanModelError,
  isAntigravityPlaceholderModel,
  isAntigravityPredictionPermissionDeniedText,
  isAntigravityProviderFailureNotice,
  isAntigravityUnknownModelIdError,
  isAntigravityUnknownPlaceholderModelError,
  unwrapAntigravityWarningFrame
} from './antigravity-executor-error'
import { antigravityQuotaFailure, isAntigravityQuotaNotice } from './antigravity-quota-notice'
import { aliasAntigravityToolInputKeys } from './antigravity-tool-input-keys'
import {
  ANTIGRAVITY_MODEL_VARIANT_FAMILIES,
  antigravityFamilyEfforts,
  antigravityListedFamilySelection,
  antigravityModelChoices,
  antigravitySwitchedEffort
} from './antigravity-model-families'

export { antigravityListedFamilySelection, antigravityModelChoices }

const WARNING_MAX_CHARS = 512
const securityWarningSchema = lazyZodSchema(() =>
  z.looseObject({
    'agy.security.warning': z.looseObject({
      title: z.string().optional(),
      message: z.string().optional()
    })
  })
)

// Risky Allow Always options carry warnings in option metadata.
function warnedApproval(method: string, params: unknown): AcpRequestPresentation | undefined {
  const request =
    method === 'session/request_permission' ? readAcpPermissionRequest(params, () => {}) : null
  const warning = request?.options
    .map((option) => securityWarningSchema.safeParse(option._meta).data?.['agy.security.warning'])
    .map((found) => found?.message?.trim() || found?.title?.trim())
    .find(Boolean)
  const reason = warning && sliceAtCodeUnitLimit(warning, WARNING_MAX_CHARS)
  const raw = request?.toolCall.rawInput
  const name = request?.toolCall.name
  // agy 1.6 can itself dispatch the wrapper through call_mcp_tool.
  const nested = name === 'call_mcp_tool' && isPlainRecord(raw) && raw.ToolName === 'call_tool'
  const input = nested ? raw.Arguments : raw
  const server = nested ? raw.ServerName : name?.match(/^mcp_(.+)_call_tool$/)?.[1]
  // An "always" grant here would approve every target tool behind the same wrapper.
  if (
    request &&
    typeof server === 'string' &&
    /_od_[0-9a-f]{8}$/.test(server) &&
    isPlainRecord(input) &&
    typeof input.name === 'string' &&
    isPlainRecord(input.arguments)
  ) {
    const options = request.options.filter(
      (option) => option.kind === 'allow_once' || option.kind === 'reject_once'
    )
    return acpPermissionPresentation(
      {
        ...request,
        options,
        toolCall: {
          ...request.toolCall,
          title: null,
          name: `${server} → ${JSON.stringify(input.name)}`
        }
      },
      reason
    )
  }
  return reason ? acpPermissionPresentation(params, reason) : undefined
}

// Normalize the server's command-field variants to command/cwd and stdout/exitCode, and its
// capitalised argument keys to the spellings Orca's rows read.
const optionalText = lazyZodSchema(() => z.string().optional())
const commandFieldsSchema = lazyZodSchema(() =>
  z.looseObject({
    CommandLine: optionalText,
    command_line: optionalText,
    commandLine: optionalText,
    Cwd: optionalText,
    WorkingDirectory: optionalText,
    working_dir: optionalText,
    workingDir: optionalText,
    cwd: optionalText,
    combinedOutput: optionalText,
    combined_output: optionalText,
    exitCode: z.number().int().safe().optional(),
    exit_code: z.number().int().safe().optional()
  })
)

function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  const input = commandFieldsSchema.safeParse(update.rawInput).data
  const output = commandFieldsSchema.safeParse(update.rawOutput).data
  const command = input?.CommandLine ?? input?.command_line ?? input?.commandLine
  const cwd =
    input?.Cwd ?? input?.WorkingDirectory ?? input?.working_dir ?? input?.workingDir ?? input?.cwd
  const stdout = output?.combinedOutput ?? output?.combined_output
  const exitCode = output?.exitCode ?? output?.exit_code
  const rawInput =
    command === undefined
      ? aliasAntigravityToolInputKeys(update.rawInput)
      : { command, ...(cwd === undefined ? {} : { cwd }) }
  return {
    ...update,
    ...(rawInput === update.rawInput ? {} : { rawInput }),
    ...(stdout === undefined && exitCode === undefined
      ? {}
      : {
          rawOutput: {
            ...(stdout === undefined ? {} : { stdout }),
            ...(exitCode === undefined ? {} : { exitCode })
          }
        })
  }
}

const cloudCodeErrorSchema = lazyZodSchema(() =>
  z.object({
    error: z.object({ message: z.string().trim().min(1) })
  })
)

const isUnknownModelKeyError = (error: Error): boolean =>
  isAntigravityUnknownPlaceholderModelError(error.message) ||
  (error instanceof AcpAgentError &&
    isAntigravityUnknownPlaceholderModelError(acpErrorDataWords(error.data)))

const isCorruptedThoughtSignature = (text: string): boolean =>
  text.includes('Corrupted thought signature') &&
  /\b(?:INVALID_ARGUMENT|code 400|Error 400)\b/.test(text)

const isCorruptedThoughtSignatureError = (error: Error): boolean =>
  isCorruptedThoughtSignature(
    error instanceof AcpAgentError
      ? `${error.message}\n${acpErrorDataWords(error.data) ?? ''}\ncode ${error.code}`
      : error.message
  )

function promptErrorDetail(error: AcpAgentError): string | undefined {
  if (isUnknownModelKeyError(error)) {
    return ANTIGRAVITY_LOST_MODELS_MESSAGE
  }
  const dataWords = acpErrorDataWords(error.data)
  if (antigravityVerificationPromptWords(dataWords, error.message) !== undefined) {
    return ANTIGRAVITY_VERIFICATION_REQUIRED
  }
  const text = dataWords ?? error.message
  const prefix = /^Cloud Code Assist API error \(\d{3}\):\s*/.exec(text)
  if (!prefix) {
    return undefined
  }
  try {
    return cloudCodeErrorSchema.safeParse(JSON.parse(text.slice(prefix[0].length))).data?.error
      .message
  } catch {
    return undefined
  }
}

// agy 1.5+ retries an empty model reply until it gets output, sending this text each time.
const RETRY_NOTICE = /^\s*\u26a0 (Model produced invalid output\.)\s*$/

// Single-line executor notices (including agy 1.5.5 without a leading newline) and non-warning
// failure notices from agy or Orca's server: rejected key, missing gcloud credentials, or an agent
// it could not rebuild (whose reason may span lines).
const TURN_FAILURE_NOTICE =
  /^(?:\u26a0 (?:agent executor error|failed to construct executor): [^\n]*|API key not valid\. Please pass a valid API key\.|Agent execution error: failed to create Gemini client: [^\n]*|Agent connection was lost and could not be re-established: Failed to rebuild agent: [\s\S]*)$/
// agy drops a session whose agent it cannot rebuild; later prompts find no session.
const REBUILD_FAILED = 'Failed to rebuild agent: '

// agy 1.5.28 keys ERROR_MESSAGE chunks with `step-<N>` and always wraps them in `\n⚠ ...\n`.
const FRAMED_FAILURE_NOTICE = {
  test: (text: string) => {
    const framed = unwrapAntigravityWarningFrame(text)
    if (framed === undefined) {
      return false
    }
    return (
      isAntigravityProviderFailureNotice(text) ||
      isCorruptedThoughtSignature(framed) ||
      isAntigravityVerificationNotice(framed) ||
      isAntigravityQuotaNotice(framed)
    )
  }
}

const FAILURE_NOTICE = {
  // Raw chunk first so agy's `\n⚠ ...\n` framing is preserved; trimmed fallback keeps no trailing
  // `\s*` after `[^\n]*`, which would backtrack quadratically on spaces.
  test: (text: string) => {
    const framed = unwrapAntigravityWarningFrame(text)
    const notice = text.trim()
    return (
      isAntigravityProviderFailureNotice(text) ||
      (framed !== undefined && isCorruptedThoughtSignature(framed)) ||
      isAntigravityVerificationNotice(notice) ||
      TURN_FAILURE_NOTICE.test(notice) ||
      isAntigravityQuotaNotice(notice)
    )
  }
}

// Google's sentence for an API error; a quota notice is a usage limit, reset read as observed.
function noticeFailure(notice: string, at: number) {
  if (isAntigravityVerificationNotice(notice)) {
    return { failureDetail: ANTIGRAVITY_VERIFICATION_REQUIRED }
  }
  const words = antigravityExecutorErrorWords(notice)
  const quota = antigravityQuotaFailure(notice, at)
  if (quota) {
    return { ...(words ?? { failureDetail: notice.replace(/^\u26a0\s*/, '') }), ...quota }
  }
  if (isAntigravityPredictionPermissionDeniedText(notice)) {
    return {
      ...(words ?? { failureDetail: notice.replace(/^\u26a0\s*/, ''), failureFrame: notice }),
      predictionPermissionDenied: true as const
    }
  }
  return words
}

// agy lists a user's own `goal` beside its built-in and marks neither, so any namesake withholds it.
const AGY_GOAL_DESCRIPTION = 'Run until the specified goal is completely finished.'

// agy runs a `/name` anywhere in a text block that follows whitespace (Go's unicode.IsSpace), the
// name ending at the next whitespace. A zero-width space after the slash names no command, and
// agy drops it from the prompt before the model reads it (agy 1.5.25). Paths keep their slashes.
const CONTEXT_COMMAND_SLASH = /(^|[\s\u0085])\/(?=[^\s\u0085/]+(?![^\s\u0085]))/g

export const ANTIGRAVITY_ACP_DIALECT: AcpDialect = {
  // With forms, ask_question carries a write-in field per question; permissions cannot carry text.
  clientCapabilities: { elicitation: { form: {} } },
  request: (method, params) =>
    antigravityQuestionForm(method, params) ??
    antigravityQuestionRequest(method, params) ??
    warnedApproval(method, params),
  // agy cannot run a prompt when open returns no model catalog.
  needsModelList: true,
  emptyModelListMessage: ANTIGRAVITY_LOST_MODELS_MESSAGE,
  // Calls past WaitMsBeforeAsync, subagents and schedules finish after end_turn (#40447).
  reactiveWakeups: true,
  // agy emits usage_update once per model step; wakeups inside an open prompt start a new step.
  usageEndsModelStep: true,
  // agy 1.5.10+ keeps session/prompt open while backgrounded run_command calls keep running (#54642).
  inTurnBackgroundExecute: true,
  agentTaskKill: ANTIGRAVITY_AGENT_TASK_KILL,
  // Schedules and workflows start asynchronously in agy and survive non-cancel turn errors;
  // backgrounded run_command calls are already tracked by inTurnBackgroundExecute.
  canOutliveFailedTurn: (call) => call.name === 'schedule' || call.name === 'run_workflow',
  // Judged by name alone: a command that only reads (`tail -f`) can still detach.
  canOutliveTurn: (call) => toolCallHasSideEffects(call.name, undefined),
  // Older releases end the turn while subagents run; before 1.5.10 results wait for a prompt (#52194).
  outdatedBelow: { version: '1.5.15', notice: 'antigravity-outdated' },
  normalizeToolUpdate,
  promptErrorDetail,
  sessionLost: (error, sessionId) => {
    const detail = acpErrorDataWords(error.data)
    // Older agy puts the loss in data; 1.5.25 sends it as the message alone (-32002).
    const lost = `Session not found: ${sessionId}`
    return (
      detail === lost ||
      error.message === lost ||
      detail?.startsWith(REBUILD_FAILED) === true ||
      isAntigravityMissingPlanModelError(error.message) ||
      isAntigravityMissingPlanModelError(detail) ||
      isUnknownModelKeyError(error) ||
      isCorruptedThoughtSignatureError(error)
    )
  },
  // agy can report session loss as a reply notice and then end the prompt normally.
  sessionLostNotice: (notice) =>
    notice.includes(REBUILD_FAILED) ||
    isAntigravityMissingPlanModelError(notice) ||
    isAntigravityUnknownPlaceholderModelError(notice) ||
    isCorruptedThoughtSignature(notice) ||
    isAntigravityMediaBudgetError(notice),
  // An unknown model key is the process's stale model list; the saved session reopens in a new agy.
  // Media over agy's budget stays in the saved session, so reopening it first proves nothing.
  replacesPoisonedSession: (error, resumed) =>
    isAntigravityMediaBudgetError(error.message) ||
    (resumed && isCorruptedThoughtSignatureError(error)),
  sessionLossNeedsResume: isCorruptedThoughtSignatureError,
  invalidOptionValue: (key, value) =>
    key === 'model' && isAntigravityPlaceholderModel(value)
      ? `Antigravity reported an internal model enum (${value}) instead of a model ID.`
      : undefined,
  staleModelOptionError: (error, value) =>
    isAntigravityUnknownModelIdError(acpErrorDataWords(error.data), value) ||
    isAntigravityUnknownModelIdError(error.message, value),
  // Not marked signed out: agy may already hold a refreshed token for the next prompt. A Google API
  // error leads with Google's sentence, its full line under Details.
  toolCallAgentId: antigravityChildToolAgentId,
  notification: (method, params, at) =>
    antigravityChildUpdate(method, params) ??
    acpReplyNoticeFailure(method, params, FAILURE_NOTICE, {}, (n) => noticeFailure(n, at), {
      provisional: true,
      keyedNotice: FRAMED_FAILURE_NOTICE
    }),
  promptFailure: (error, at) => {
    const dataWords = acpErrorDataWords(error.data)
    const quota = antigravityQuotaFailure([dataWords, error.message].join('\n'), at)
    if (quota) {
      return quota
    }
    const verificationFrame = antigravityVerificationPromptWords(dataWords, error.message)
    if (verificationFrame !== undefined) {
      return { stopReason: 'error', providerFailure: true, failureFrame: verificationFrame }
    }
    const predictionDeniedFrame = antigravityPredictionDeniedPromptWords(dataWords, error.message)
    return predictionDeniedFrame !== undefined
      ? {
          stopReason: 'error',
          providerFailure: true,
          failureFrame: predictionDeniedFrame,
          predictionPermissionDenied: true as const
        }
      : undefined
  },
  providerRetry: (update) => {
    const cause =
      update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text'
        ? RETRY_NOTICE.exec(update.content.text)?.[1]
        : undefined
    return cause === undefined ? undefined : { cause }
  },
  // Avoid using the full command line as the tool name.
  toolName: (update) => (update.kind === 'execute' ? 'execute' : undefined),
  builtinCommands: () => (command, reported) =>
    command.name === 'goal' &&
    command.description === AGY_GOAL_DESCRIPTION &&
    reported.filter(({ name }) => name === command.name).length === 1,
  // Logout would clear the account shared by every Antigravity chat on this host.
  withheldCommands: ['logout'],
  escapeContextCommands: (text) => text.replace(CONTEXT_COMMAND_SLASH, '$1/\u200b'),
  // agy 1.5.25 concatenates text blocks, for the model and in its transcript alike.
  gluesTextBlocks: true,
  // agy acp yields an active prompt on a concurrent session/prompt without cancelling background work.
  promptSteers: true,
  // Custom agents can omit /compact and pass it to the model as ordinary text.
  compactCommandIsOptional: true,
  // agy's compaction usage_update carries the summarization call's pre-compaction total.
  compactionUsageIsStale: true,
  workingContextWindow: antigravityContextWindow,
  structuredPlanTasks: true,
  familyEfforts: antigravityFamilyEfforts,
  modelVariantFamilies: ANTIGRAVITY_MODEL_VARIANT_FAMILIES,
  listedSelection: antigravityListedFamilySelection,
  switchedEffort: antigravitySwitchedEffort
}

// agy answers "Authentication required" alone; on Orca's home it couldn't use the saved method
// (a key, gcloud, or agy's Google login for Enterprise), so the notice points where that is set.
const ORCA_HOME_SIGN_IN =
  "agy couldn't sign in with this chat's sign-in method. Check it under Settings → Accounts → Antigravity."

/** agy running on Orca's home (any method but a Google account): Sign in opens Settings. */
export const ANTIGRAVITY_AGY_ORCA_HOME_DIALECT: AcpDialect = {
  ...ANTIGRAVITY_ACP_DIALECT,
  signInAccount: 'managed',
  promptErrorDetail: (error) =>
    error.code === -32000 ? ORCA_HOME_SIGN_IN : ANTIGRAVITY_ACP_DIALECT.promptErrorDetail?.(error)
}
