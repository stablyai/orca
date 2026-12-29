import { ANTIGRAVITY_VERIFICATION_REQUIRED } from '../../../shared/agent-accounts/antigravity/antigravity-account-verification'
import type { AcpDialect, AcpTurnEnding } from './acp-dialect'

// agy's line for a Google API error it couldn't run a turn past, e.g. "<warning sign> agent executor error:
// generating and executing: Error 400, Message: API key not valid. ..., Status: INVALID_ARGUMENT,
// Details: [map[...]]". The message is Google's own sentence; the status and details are for support.
// The bundle must stay ASCII, so the warning sign is escaped.
const MAX_PARSED_LENGTH = 16_384
// Google names a refused key in its ErrorInfo reason (API_KEY_INVALID, API_KEY_EXPIRED, ...).
const KEY_REASON = /\breason:API_KEY_[A-Z_]+/
const KEY_REASON_SIGNAL = /\breason:API_KEY_[A-Z_]+\b|"reason"[ \t]*:[ \t]*"API_KEY_[A-Z_]+"/
const VERIFICATION_REASON =
  /\breason:VALIDATION_REQUIRED\b|"reason"[ \t]*:[ \t]*"VALIDATION_REQUIRED"/
const PERMISSION_DENIED_SIGNAL = /\bPERMISSION_DENIED\b|\(403\)|\bError 403\b|\bcode 403\b/
const HTTP_403_SIGNAL = /\(403\)|\b(?:Error|code|status|HTTP) 403\b|"code"[ \t]*:[ \t]*403\b/i
const PERMISSION_DENIED_STATUS = /\bPERMISSION_DENIED\b/
const PREDICTION_PERMISSION_NAME = 'aiplatform.endpoints.predict'
const PREDICTION_PERMISSION = /(?<![A-Za-z0-9._-])aiplatform\.endpoints\.predict(?![A-Za-z0-9._-])/
const EXECUTOR_API_ERROR =
  /^(\u26a0 agent executor error: [^\n]*?Error (\d{3}), Message: ([^\n]*?)), Status: ([A-Z_]+)(?:, Details: ([^\n]*))?$/
const PLACEHOLDER_MODEL_ENUM = /^MODEL_PLACEHOLDER_[A-Za-z0-9_]+$/
const UNKNOWN_PLACEHOLDER_MODEL_KEY = /\bunknown model key MODEL_PLACEHOLDER_[A-Za-z0-9_]+\b/
const UNKNOWN_MODEL_ID_ERROR = /(?:^|:\s*)Unknown model ID:\s*(\S+)$/
const MISSING_PLAN_MODEL =
  /^(?:\u26a0 )?failed to construct executor: plan model not specified(?:; you must specify a valid model)?$/
// agy formats Google RPC / HTTP / executor failures as standalone "<warning sign> ..." chunks
// before closing the prompt with end_turn. Reject blank-line paragraph breaks so assistant prose
// starting with a quoted warning is never misclassified as a provider failure.
const BLANK_LINE = /\r?\n[ \t]*\r?\n/
const GOOGLE_RPC_STATUS_ERROR =
  /^\u26a0 (?:CANCELLED|UNKNOWN|INVALID_ARGUMENT|DEADLINE_EXCEEDED|NOT_FOUND|ALREADY_EXISTS|PERMISSION_DENIED|RESOURCE_EXHAUSTED|FAILED_PRECONDITION|ABORTED|OUT_OF_RANGE|UNIMPLEMENTED|INTERNAL|UNAVAILABLE|DATA_LOSS|UNAUTHENTICATED) \(code (?:[45]\d{2}|[1-9]|1[0-6])\)(?::(?: |$|\r?\n)|$)/
const EXECUTOR_OR_REQUEST_ERROR =
  /^\u26a0 (?:(?:agent executor error|failed to construct executor|request failed \(code [45]\d{2}\)|request failed with status [45]\d{2}):(?: |$|\r?\n)|request failed with empty body \(code [45]\d{2}\)$)/
// agy's last words after its retries on a dropped stream run out; it ends the turn normally.
const NETWORK_ISSUE_NOTICE =
  '\u26a0 There was a network issue connecting to the server, please try again.'

const CONNECTION_FAILURES = {
  connection_closed: 'the connection closed',
  connection_refused: 'the connection was refused',
  request_timed_out: 'the request timed out',
  stream_idle_timeout: 'the response stream timed out',
  network_error: 'a network error occurred'
}

export const antigravityConnectionFailureDetail: NonNullable<
  AcpDialect['connectionFailureDetail']
> = (notice, reason, attempt) => {
  if (notice !== NETWORK_ISSUE_NOTICE) {
    return undefined
  }
  const recovery =
    reason === 'connection_closed' && attempt > 1
      ? 'If this keeps happening in this chat, try a new chat with a short summary.'
      : 'Try again in a moment.'
  return `Antigravity stopped retrying. On attempt ${attempt}, ${CONNECTION_FAILURES[reason]}. ${recovery}`
}

// agy resolves the media of every message in its own history for each request and refuses it past
// a budget: "... resolving message[52] media: mediaresolve: request inline media budget exceeded:
// request media exceeds limit 25165824". That earlier message fails every later turn, /compact,
// a reload and a fork alike (agy 1.5.31), so only a new session continues the chat.
const MEDIA_BUDGET_EXCEEDED =
  /^\u26a0 agent executor error: [^\n]*?\bmediaresolve: request inline media budget exceeded\b/
const MEDIA_BUDGET_LIMIT = /\bexceeds limit (\d{1,15})$/
const MIB = 1024 * 1024

export const ANTIGRAVITY_LOST_MODELS_MESSAGE =
  'Antigravity lost track of its models. Send your message again to restart it and continue this chat.'

/** Names agy's limit, rounded to a tenth of a MiB, only when it gave one of at least 1 MiB. */
function antigravityMediaBudgetMessage(limitBytes?: number): string {
  const mib = limitBytes && limitBytes >= MIB ? Math.round((limitBytes / MIB) * 10) / 10 : undefined
  const limit = mib === undefined ? 'limit' : `${mib} MiB limit`
  return `Images or videos already in this chat are over Antigravity's ${limit} for one request. Send your message again to continue in a new conversation that has the earlier messages but not those attachments.`
}

export const isAntigravityMediaBudgetError = (text: string | undefined): boolean =>
  text !== undefined && text.length <= MAX_PARSED_LENGTH && MEDIA_BUDGET_EXCEEDED.test(text)

export const isAntigravityPlaceholderModel = (value: string): boolean =>
  PLACEHOLDER_MODEL_ENUM.test(value.trim())

export const isAntigravityUnknownPlaceholderModelError = (text: string | undefined): boolean =>
  text !== undefined && UNKNOWN_PLACEHOLDER_MODEL_KEY.test(text)

export const isAntigravityMissingPlanModelError = (text: string | undefined): boolean =>
  text !== undefined && MISSING_PLAN_MODEL.test(text.trim())

export function isAntigravityUnknownModelIdError(
  text: string | undefined,
  requestedModel: string
): boolean {
  if (!text || !requestedModel || isAntigravityPlaceholderModel(requestedModel)) {
    return false
  }
  const matched = UNKNOWN_MODEL_ID_ERROR.exec(text.trim())?.[1]?.replace(/\.$/, '')
  if (!matched || isAntigravityPlaceholderModel(matched)) {
    return false
  }
  if (matched === requestedModel) {
    return true
  }
  const boundary = matched[requestedModel.length]
  return (
    matched.startsWith(requestedModel) &&
    matched.length > requestedModel.length + 1 &&
    (boundary === '-' || boundary === ':')
  )
}

export const isAntigravityVerificationErrorText = (text: string | undefined): boolean =>
  text !== undefined &&
  text.length <= MAX_PARSED_LENGTH &&
  PERMISSION_DENIED_SIGNAL.test(text) &&
  VERIFICATION_REASON.test(text)

/** Bounded check for prompt RPC errors so oversized or non-verification failures allocate nothing. */
export function antigravityVerificationPromptWords(
  dataWords: string | undefined,
  message: string
): string | undefined {
  const dataLength = dataWords?.length ?? 0
  const totalLength =
    dataWords && message ? dataLength + 1 + message.length : dataLength + message.length
  if (totalLength === 0 || totalLength > MAX_PARSED_LENGTH) {
    return undefined
  }
  if (!dataWords?.includes('VALIDATION_REQUIRED') && !message.includes('VALIDATION_REQUIRED')) {
    return undefined
  }
  const combined = dataWords && message ? `${dataWords}\n${message}` : (dataWords ?? message)
  return isAntigravityVerificationErrorText(combined) ? combined : undefined
}

/** Bounded provider-error predicate for Google's exact 403 prediction permission denial. */
export const isAntigravityPredictionPermissionDeniedText = (text: string | undefined): boolean =>
  text !== undefined &&
  text.length <= MAX_PARSED_LENGTH &&
  text.includes(PREDICTION_PERMISSION_NAME) &&
  !VERIFICATION_REASON.test(text) &&
  !KEY_REASON_SIGNAL.test(text) &&
  HTTP_403_SIGNAL.test(text) &&
  PERMISSION_DENIED_STATUS.test(text) &&
  PREDICTION_PERMISSION.test(text)

/** Bounded check for prompt RPC errors so oversized or non-matching failures allocate nothing. */
export function antigravityPredictionDeniedPromptWords(
  dataWords: string | undefined,
  message: string
): string | undefined {
  const dataLength = dataWords?.length ?? 0
  const totalLength =
    dataWords && message ? dataLength + 1 + message.length : dataLength + message.length
  if (totalLength === 0 || totalLength > MAX_PARSED_LENGTH) {
    return undefined
  }
  if (
    !dataWords?.includes(PREDICTION_PERMISSION_NAME) &&
    !message.includes(PREDICTION_PERMISSION_NAME)
  ) {
    return undefined
  }
  const combined = dataWords && message ? `${dataWords}\n${message}` : (dataWords ?? message)
  return isAntigravityPredictionPermissionDeniedText(combined) ? combined : undefined
}

export function unwrapAntigravityWarningFrame(text: string): string | undefined {
  let start = 0
  if (text.startsWith('\n\u26a0 ')) {
    start = 1
  } else if (text.startsWith('\r\n\u26a0 ')) {
    start = 2
  } else {
    return undefined
  }
  let end = text.length
  if (text.endsWith('\r\n')) {
    end -= 2
  } else if (text.endsWith('\n')) {
    end -= 1
  } else {
    return undefined
  }
  const body = text.slice(start, end)
  return body.endsWith('\n') || body.endsWith('\r') ? undefined : body
}

function isAntigravityProviderFailureBody(notice: string): boolean {
  if (!notice.startsWith('\u26a0 ')) {
    return false
  }
  return (
    (notice === NETWORK_ISSUE_NOTICE ||
      GOOGLE_RPC_STATUS_ERROR.test(notice) ||
      EXECUTOR_OR_REQUEST_ERROR.test(notice)) &&
    !BLANK_LINE.test(notice)
  )
}

/** Matches agy's raw `\n<warning sign> ...\n` ACP notice framing; bare prose is rejected. */
export function isAntigravityProviderFailureNotice(text: string): boolean {
  const body = unwrapAntigravityWarningFrame(text)
  return body !== undefined && isAntigravityProviderFailureBody(body)
}
/** agy's executor-error line for a Google API error as Google's sentence first, then the whole
 *  line, broken at its Status and Details, under Details. Other notices keep their own words. */
export function antigravityExecutorErrorWords(
  notice: string
): Pick<AcpTurnEnding, 'failureDetail' | 'failureFrame'> | undefined {
  if (isAntigravityUnknownPlaceholderModelError(notice)) {
    return { failureDetail: ANTIGRAVITY_LOST_MODELS_MESSAGE, failureFrame: notice }
  }
  // The lazy groups backtrack on a long line; agy's own lines are far shorter, and a longer one
  // keeps its raw words.
  if (notice.length > MAX_PARSED_LENGTH) {
    return undefined
  }
  if (MEDIA_BUDGET_EXCEEDED.test(notice)) {
    const limit = MEDIA_BUDGET_LIMIT.exec(notice)?.[1]
    return {
      failureDetail: antigravityMediaBudgetMessage(limit === undefined ? undefined : Number(limit)),
      failureFrame: notice
    }
  }
  const match = EXECUTOR_API_ERROR.exec(notice)
  if (!match) {
    if (isAntigravityProviderFailureBody(notice) && isAntigravityVerificationErrorText(notice)) {
      return { failureDetail: ANTIGRAVITY_VERIFICATION_REQUIRED, failureFrame: notice }
    }
    return undefined
  }
  const [, lead, code, rawMessage, status, details] = match
  const message = rawMessage.trim()
  const keyRejected = details !== undefined && KEY_REASON.test(details)
  const failureDetail =
    status === 'PERMISSION_DENIED' && details && VERIFICATION_REASON.test(details)
      ? ANTIGRAVITY_VERIFICATION_REQUIRED
      : !message
        ? `Google returned error ${code} (${status}).`
        : keyRejected
          ? `Google rejected the API key: ${message}`
          : `Google returned an error: ${message}`
  return {
    failureDetail,
    failureFrame: [
      lead,
      `Status: ${status}`,
      ...(details === undefined ? [] : [`Details: ${details}`])
    ].join('\n')
  }
}
