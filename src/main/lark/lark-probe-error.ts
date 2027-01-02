import {
  LARK_CONNECT_ERRORS,
  larkEndpoints,
  type LarkRegion
} from '#shared/connector-bot-lark-contract'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '#shared/connectors/local-connector-host-contract'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { startSpan } from '../observability/tracer'
import { LarkEndpointOverrideError, resolveLarkEndpoints } from './lark-endpoint-overrides'
import type { LarkAccessProbeResult, LarkBotInfo } from './lark-rest-client'
import {
  isLarkAuthError,
  isLarkPermissionPendingError,
  LarkApiError,
  type LarkRawRecord
} from './lark-http-transport'
import { checkLarkSendAsBotPermission } from './lark-send-permission'

const API_CODE_ERRORS: Record<number, string> = {
  21001: LARK_CONNECT_ERRORS.platformPolicy,
  11205: LARK_CONNECT_ERRORS.botFeatureDisabled,
  230006: LARK_CONNECT_ERRORS.botFeatureDisabled
}
const NETWORK_ERR_RE =
  /net::ERR_|fetch failed|\bECONN|ENOTFOUND|ETIMEDOUT|EAI_|UND_ERR_|CERT_|SELF[_ -]SIGNED|UNABLE_TO_VERIFY|ERR_TLS_|ERR_SSL_|AbortError|TimeoutError/i
const REDIRECT_ERR_RE = /redirect/i
const CERTIFICATE_ERR_RE = /CERT_|SELF[_ -]SIGNED|UNABLE_TO_VERIFY/i

/** Node names the certificate in the error's code, or in that of its cause. */
const isCertificateError = (error: unknown): boolean =>
  error instanceof Error &&
  (CERTIFICATE_ERR_RE.test(`${Reflect.get(error, 'code') ?? ''} ${error.message}`) ||
    isCertificateError(error.cause))

export function reportLarkConnectError(
  region: LarkRegion,
  error: unknown,
  appSecret: string,
  ownServer = false
) {
  const api = error instanceof LarkApiError ? error : null
  const raw = api ? api.apiMessage : error instanceof Error ? `${error.name}: ${error.message}` : ''
  const message = (appSecret ? raw.replaceAll(appSecret, '[redacted]') : raw)
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240)
  const code = api
    ? api.code === null
      ? LARK_CONNECT_ERRORS.network
      : (API_CODE_ERRORS[api.code] ?? LARK_CONNECT_ERRORS.apiRefused)
    : ownServer && isCertificateError(error)
      ? LARK_CONNECT_ERRORS.certificate
      : NETWORK_ERR_RE.test(message) || (ownServer && REDIRECT_ERR_RE.test(message))
        ? LARK_CONNECT_ERRORS.network
        : error instanceof CredentialDecryptionError ||
            (error instanceof Error && error.message === LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE)
          ? LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
          : error instanceof LarkEndpointOverrideError
            ? LARK_CONNECT_ERRORS.invalidEndpointSetting
            : 'connect_failed'
  const detail =
    api && api.code !== null && code === LARK_CONNECT_ERRORS.apiRefused
      ? message
        ? `${message} (${api.code})`
        : String(api.code)
      : error instanceof LarkEndpointOverrideError
        ? error.message
        : undefined
  const entry = {
    region,
    step: api?.path ?? 'connect',
    code: api?.code ?? null,
    error: code,
    message
  }
  startSpan('lark.connect-manual', {
    attributes: { region, step: entry.step, code: entry.code ?? 'none', error: code }
  }).fail(message || code)
  console.warn('[lark] connectManual failed', entry)
  return { ok: false as const, error: code, ...(detail ? { detail } : {}) }
}

/** The refusal when this host's endpoint env overrides are malformed; null when they resolve. */
export function larkEndpointSettingFailure(region: LarkRegion, domainOverride?: string) {
  try {
    resolveLarkEndpoints(larkEndpoints(region).openApiBaseUrl, domainOverride)
    return null
  } catch (error) {
    if (!(error instanceof LarkEndpointOverrideError)) {
      throw error
    }
    return {
      ok: false as const,
      error: LARK_CONNECT_ERRORS.invalidEndpointSetting,
      detail: error.message
    }
  }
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
