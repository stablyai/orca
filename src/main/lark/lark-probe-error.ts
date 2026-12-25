import {
  LARK_CONNECT_ERRORS,
  larkEndpoints,
  type LarkRegion
} from '../../shared/connector-bot-lark-contract'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '../../shared/connectors/local-connector-host-contract'
import { startSpan } from '../observability/tracer'
import { LarkEndpointOverrideError, resolveLarkEndpoints } from './lark-endpoint-overrides'
import type { LarkAccessProbeResult, LarkBotInfo } from './lark-rest-client'
import {
  isLarkAuthError,
  isLarkPermissionPendingError,
  LarkApiError,
  type LarkRawRecord
} from './lark-http-transport'
import { checkLarkAppScopes, isLarkGroupMsgPermissionError } from './lark-send-permission'

const API_CODE_ERRORS: Record<number, string> = {
  21001: LARK_CONNECT_ERRORS.platformPolicy,
  11205: LARK_CONNECT_ERRORS.botFeatureDisabled,
  230006: LARK_CONNECT_ERRORS.botFeatureDisabled
}
const NETWORK_ERR_RE =
  /net::ERR_|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_|UND_ERR_|CERT_|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS_|ERR_SSL_|AbortError|TimeoutError/i

export function reportLarkConnectError(region: LarkRegion, error: unknown, appSecret: string) {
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
    : NETWORK_ERR_RE.test(message)
      ? LARK_CONNECT_ERRORS.network
      : error instanceof Error && error.message === LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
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
  let scopeGroupMsgStatus: LarkAccessProbeResult['groupMsgStatus'] = 'unknown'
  try {
    const scopeCheck = await checkLarkAppScopes(client)
    canSendReplies = scopeCheck.canSendReplies
    scopeGroupMsgStatus = scopeCheck.groupMsgStatus
  } catch (error) {
    const failed = classifyProbeError(error, id)
    if (failed) {
      return failed
    }
  }
  let result: LarkAccessProbeResult
  let sampleChat: { chatId: string } | undefined
  try {
    sampleChat = (await client.listChats({ pageSize: 1 })).items[0]
  } catch (error) {
    const classified = classifyProbeError(error, id)
    // Never downgrade a listChats permission failure (e.g. im:chat:readonly) to connected.
    result =
      classified?.status === 'pending_admin'
        ? { ...classified, appEnabled: true }
        : (classified ?? {
            status: scopeGroupMsgStatus === 'pending_admin' ? 'pending_admin' : 'connected',
            ...id,
            groupMsgStatus: scopeGroupMsgStatus,
            appEnabled: true
          })
    return result.status !== 'auth_error' && canSendReplies !== undefined
      ? { ...result, canSendReplies }
      : result
  }
  if (!sampleChat) {
    // No chat to sample yet: keep base 'unknown' when scope is active/unknown, but surface missing/pending_admin.
    const noChatGroupStatus =
      scopeGroupMsgStatus === 'missing' || scopeGroupMsgStatus === 'pending_admin'
        ? scopeGroupMsgStatus
        : 'unknown'
    result = {
      status: noChatGroupStatus === 'pending_admin' ? 'pending_admin' : 'connected',
      ...id,
      groupMsgStatus: noChatGroupStatus,
      appEnabled: true
    }
  } else {
    try {
      await client.listMessages({ containerId: sampleChat.chatId, pageSize: 1 })
      result = { status: 'connected', ...id, groupMsgStatus: 'active', appEnabled: true }
    } catch (error) {
      const classified = classifyProbeError(error, id)
      result =
        classified?.status === 'pending_admin'
          ? {
              ...classified,
              ...(scopeGroupMsgStatus === 'missing' && isLarkGroupMsgPermissionError(error)
                ? { status: 'connected' as const, groupMsgStatus: 'missing' as const }
                : {}),
              appEnabled: true
            }
          : (classified ?? {
              status: scopeGroupMsgStatus === 'pending_admin' ? 'pending_admin' : 'connected',
              ...id,
              groupMsgStatus: scopeGroupMsgStatus,
              appEnabled: true
            })
    }
  }
  return result.status !== 'auth_error' && canSendReplies !== undefined
    ? { ...result, canSendReplies }
    : result
}
