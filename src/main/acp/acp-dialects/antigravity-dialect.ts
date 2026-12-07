import { z } from 'zod'
import {
  ANTIGRAVITY_VERIFICATION_REQUIRED,
  isAntigravityVerificationNotice
} from '../../../shared/agent-accounts/antigravity/antigravity-account-verification'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { legacyAgentSessionQuestionAnswers } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { AcpAgentError, AcpRpcError, acpErrorDataWords } from '../transport/acp-errors'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import {
  ACP_FORM_ELICITATION_METHOD,
  acpFormElicitationPresentation
} from '../requests/acp-form-elicitation'
import { acpPermissionPresentation } from '../requests/acp-timeline-requests'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { pendingAcpResolution, type AcpDialect, type AcpRequestPresentation } from './acp-dialect'
import { acpReplyNoticeFailure } from './acp-reply-notice-failure'
import { antigravityChildUpdate } from './antigravity-child-sessions'
import {
  ANTIGRAVITY_POISONED_MODEL_MESSAGE,
  antigravityExecutorErrorWords,
  antigravityVerificationPromptWords,
  isAntigravityMissingPlanModelError,
  isAntigravityPlaceholderModel,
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
  antigravityListedFamilySelection
} from './antigravity-model-families'
import { parseAntigravityLevelModelId } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'

export { antigravityListedFamilySelection }

// The server's question forms open with only a count; each field's title is the real question.
const QUESTION_FORM_MESSAGE = /^The agent has (?:a question|\d+ questions)\.$/
const formMessageSchema = lazyZodSchema(() =>
  z.looseObject({ mode: z.literal('form'), message: z.string() })
)

function questionForm(method: string, params: unknown): AcpRequestPresentation | undefined {
  if (method !== ACP_FORM_ELICITATION_METHOD) {
    return undefined
  }
  const form = formMessageSchema.safeParse(params).data
  return form && QUESTION_FORM_MESSAGE.test(form.message)
    ? acpFormElicitationPresentation({ ...form, message: '' })
    : undefined
}

// Formless servers ask via interaction_ permissions; never auto-approve them, even in yolo mode.
function questionRequest(method: string, params: unknown): AcpRequestPresentation | undefined {
  const request =
    method === 'session/request_permission' ? readAcpPermissionRequest(params, () => {}) : null
  if (!request?.toolCall.toolCallId.startsWith('interaction_')) {
    return undefined
  }
  const body = {
    kind: 'question' as const,
    question: request.toolCall.title ?? 'Question',
    options: request.options.map((option) => ({ id: option.optionId, label: option.name })),
    resolution: pendingAcpResolution
  }
  return {
    body,
    reply: (response) => {
      if (response === null) {
        return { outcome: { outcome: 'cancelled' } }
      }
      const answers =
        response.kind === 'answers'
          ? response.answers
          : legacyAgentSessionQuestionAnswers(body, response.optionId)
      const [answer] = answers ?? []
      const optionId = answer?.optionIds[0]
      // The server accepts one offered choice and no free text.
      if (
        answers?.length !== 1 ||
        answer?.optionIds.length !== 1 ||
        answer.other?.trim() ||
        !body.options.some((option) => option.id === optionId)
      ) {
        throw new AcpRpcError(-32602, 'Question answer must choose one offered option')
      }
      return { outcome: { outcome: 'selected', optionId } }
    }
  }
}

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
  return warning
    ? acpPermissionPresentation(params, warning.slice(0, WARNING_MAX_CHARS))
    : undefined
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

const isPoisonedModelError = (error: Error): boolean =>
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
  if (isPoisonedModelError(error)) {
    return ANTIGRAVITY_POISONED_MODEL_MESSAGE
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
  return quota
    ? { ...(words ?? { failureDetail: notice.replace(/^\u26a0\s*/, '') }), ...quota }
    : words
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
    questionForm(method, params) ??
    questionRequest(method, params) ??
    warnedApproval(method, params),
  // Calls past WaitMsBeforeAsync, subagents and schedules finish after end_turn (#40447).
  reactiveWakeups: true,
  // agy emits usage_update once per model step; wakeups inside an open prompt start a new step.
  usageEndsModelStep: true,
  // agy 1.5.10+ keeps session/prompt open while backgrounded run_command calls keep running (#54642).
  inTurnBackgroundExecute: true,
  // Older releases end the turn while subagents run; before 1.5.10 results wait for a prompt (#52194).
  outdatedBelow: { version: '1.5.15', notice: 'antigravity-outdated' },
  normalizeToolUpdate,
  promptErrorDetail,
  sessionLost: (error, sessionId) => {
    const detail = acpErrorDataWords(error.data)
    return (
      detail === `Session not found: ${sessionId}` ||
      detail?.startsWith(REBUILD_FAILED) === true ||
      isAntigravityMissingPlanModelError(error.message) ||
      isAntigravityMissingPlanModelError(detail) ||
      isPoisonedModelError(error) ||
      isCorruptedThoughtSignatureError(error)
    )
  },
  // agy can report session loss as a reply notice and then end the prompt normally.
  sessionLostNotice: (notice) =>
    notice.includes(REBUILD_FAILED) ||
    isAntigravityMissingPlanModelError(notice) ||
    isAntigravityUnknownPlaceholderModelError(notice) ||
    isCorruptedThoughtSignature(notice),
  replacesPoisonedSession: (error) =>
    isPoisonedModelError(error) || isCorruptedThoughtSignatureError(error),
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
  notification: (method, params, at) =>
    antigravityChildUpdate(method, params) ??
    acpReplyNoticeFailure(method, params, FAILURE_NOTICE, {}, (n) => noticeFailure(n, at), {
      provisional: true,
      unkeyedOnly: true
    }),
  promptFailure: (error, at) => {
    const dataWords = acpErrorDataWords(error.data)
    const quota = antigravityQuotaFailure([dataWords, error.message].join('\n'), at)
    if (quota) {
      return quota
    }
    const verificationFrame = antigravityVerificationPromptWords(dataWords, error.message)
    return verificationFrame !== undefined
      ? { stopReason: 'error', providerFailure: true, failureFrame: verificationFrame }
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
  // agy acp yields an active prompt on a concurrent session/prompt without cancelling background work.
  promptSteers: true,
  // agy's compaction usage_update carries the summarization call's pre-compaction total.
  compactionUsageIsStale: true,
  familyEfforts: antigravityFamilyEfforts,
  modelVariantFamilies: ANTIGRAVITY_MODEL_VARIANT_FAMILIES,
  listedSelection: antigravityListedFamilySelection,
  levelModelId: parseAntigravityLevelModelId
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
