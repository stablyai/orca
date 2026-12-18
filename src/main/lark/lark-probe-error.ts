import {
  LARK_CONNECT_ERRORS,
  type ConnectorLarkResult,
  type LarkRegion
} from '../../shared/connector-bot-lark-contract'
import { startSpan } from '../observability/tracer'
import type { LarkAccessProbeResult, LarkBotInfo } from './lark-rest-client'
import {
  isLarkAuthError,
  isLarkPermissionPendingError,
  LarkApiError,
  type LarkRawRecord
} from './lark-http-transport'
import { checkLarkSendAsBotPermission } from './lark-send-permission'

const PLATFORM_POLICY_CODE = 21001
const BOT_FEATURE_DISABLED_CODES = new Set([11205, 230006])
const ERROR_CODE_RE = /^[a-z][a-z0-9_]{1,40}$/
const NETWORK_ERR_RE =
  /net::ERR_|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_|UND_ERR_|CERT_|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS_|ERR_SSL_/i
const SECRET_TEXT_RE =
  /\b(?:Bearer\s+\S+|(?:app_secret|client_secret|tenant_access_token|app_access_token|access_token|refresh_token|secret|token)\s*[:=]\s*["']?[^\s"',;}]+["']?|(?:t|u|a)-[A-Za-z0-9._-]{8,})\b/gi

export function sanitizeLarkErrorText(text: string, appSecret?: string): string {
  return (appSecret ? text.replaceAll(appSecret, '[redacted]') : text)
    .replace(SECRET_TEXT_RE, '[redacted]')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ')
    .trim()
    .slice(0, 240)
    .trim()
}

function isLarkNetworkError(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof LarkApiError) {
    return false
  }
  if (error.name === 'AbortError' || error.name === 'TimeoutError') {
    return true
  }
  const { cause } = error
  const causeText =
    typeof cause === 'object' && cause !== null
      ? `${cause instanceof Error ? cause.message : ''} ${'code' in cause ? String(cause.code) : ''}`
      : ''
  return NETWORK_ERR_RE.test(`${error.message} ${causeText}`)
}

export function classifyLarkConnectError(
  error: unknown,
  appSecret?: string
): { error: string; detail?: string; step: string; apiCode: number | null; logMessage: string } {
  if (!(error instanceof LarkApiError)) {
    const raw = error instanceof Error ? error.message : 'connect_failed'
    const code = isLarkNetworkError(error)
      ? LARK_CONNECT_ERRORS.network
      : ERROR_CODE_RE.test(raw)
        ? raw
        : 'connect_failed'
    return {
      error: code,
      step: 'connectManual',
      apiCode: null,
      logMessage: sanitizeLarkErrorText(raw, appSecret)
    }
  }
  const logMessage = sanitizeLarkErrorText(error.apiMessage, appSecret)
  const step = sanitizeLarkErrorText(error.path, appSecret) || 'api'
  const base = { step, apiCode: error.code, logMessage }
  if (error.code === PLATFORM_POLICY_CODE) {
    return { error: LARK_CONNECT_ERRORS.platformPolicy, ...base }
  }
  if (error.code !== null && BOT_FEATURE_DISABLED_CODES.has(error.code)) {
    return { error: LARK_CONNECT_ERRORS.botFeatureDisabled, ...base }
  }
  if (isLarkAuthError(error)) {
    return { error: 'invalid_credentials', ...base }
  }
  const detail =
    logMessage && error.code !== null
      ? `${logMessage} (${error.code})`
      : logMessage || (error.code !== null ? String(error.code) : undefined)
  return { error: LARK_CONNECT_ERRORS.apiRefused, ...(detail ? { detail } : {}), ...base }
}

export function reportLarkConnectError(
  region: LarkRegion,
  error: unknown,
  appSecret?: string
): Extract<ConnectorLarkResult<never>, { ok: false }> {
  const {
    error: code,
    detail,
    step,
    apiCode,
    logMessage
  } = classifyLarkConnectError(error, appSecret)
  const attrs = { region, step, code: apiCode, error: code }
  console.warn('[lark] connectManual failed', { ...attrs, message: logMessage })
  startSpan('bots.lark.connectManual.failed', { attributes: attrs }).fail(logMessage || code)
  return detail ? { ok: false, error: code, detail } : { ok: false, error: code }
}

export function classifyProbeError(
  error: unknown,
  id: { botOpenId?: string; botName?: string }
): LarkAccessProbeResult | null {
  const errorCode = error instanceof LarkApiError ? error.code : null
  if (isLarkAuthError(error)) {
    return { status: 'auth_error', ...id, groupMsgStatus: 'unknown', errorCode }
  }
  return isLarkPermissionPendingError(error)
    ? { status: 'pending_admin', ...id, groupMsgStatus: 'pending_admin', errorCode }
    : null
}

export async function probeLarkAccess(client: {
  getBotInfo: () => Promise<LarkBotInfo>
  listChats: (options?: { pageSize?: number }) => Promise<{ items: { chatId: string }[] }>
  listMessages: (input: { containerId: string; pageSize?: number }) => Promise<unknown>
  authedGet: (path: string) => Promise<LarkRawRecord>
}): Promise<LarkAccessProbeResult> {
  let info: LarkBotInfo
  try {
    info = await client.getBotInfo()
  } catch (error) {
    const failed = classifyProbeError(error, {})
    if (failed) {
      return failed
    }
    throw error
  }
  const id = { botOpenId: info.openId || undefined, botName: info.appName || undefined }
  if (info.activateStatus !== 2) {
    return { status: 'pending_enable', ...id, groupMsgStatus: 'pending_admin', appEnabled: false }
  }
  let canSendReplies: boolean | undefined
  try {
    canSendReplies = await checkLarkSendAsBotPermission(client)
  } catch (error) {
    const failed = classifyProbeError(error, id)
    if (failed) {
      return failed
    }
  }
  let result: LarkAccessProbeResult
  try {
    const chat = (await client.listChats({ pageSize: 1 })).items[0]
    if (!chat) {
      // No chat to read from: group messages are untested, not working.
      result = { status: 'connected', ...id, groupMsgStatus: 'unknown', appEnabled: true }
    } else {
      await client.listMessages({ containerId: chat.chatId, pageSize: 1 })
      result = { status: 'connected', ...id, groupMsgStatus: 'active', appEnabled: true }
    }
  } catch (error) {
    const classified = classifyProbeError(error, id)
    result =
      classified?.status === 'pending_admin'
        ? { ...classified, appEnabled: true }
        : (classified ?? {
            status: 'connected',
            ...id,
            groupMsgStatus: 'unknown',
            appEnabled: true
          })
  }
  return result.status !== 'auth_error' && canSendReplies !== undefined
    ? { ...result, canSendReplies }
    : result
}
