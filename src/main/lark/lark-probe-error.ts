import {
  LARK_CONNECT_ERRORS,
  larkEndpoints,
  type LarkGroupMsgStatus,
  type LarkRegion
} from '#shared/connector-bot-lark-contract'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '#shared/connectors/local-connector-host-contract'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { startSpan } from '../observability/tracer'
import { LarkEndpointOverrideError, resolveLarkEndpoints } from './lark-endpoint-overrides'
import type { LarkAccessProbeResult, LarkBotInfo } from './lark-rest-client'
import {
  asLarkNumber,
  asLarkRecord,
  asLarkString,
  isLarkAuthError,
  isLarkPermissionPendingError,
  LarkApiError,
  type LarkRawRecord
} from './lark-http-transport'
import { checkLarkSendAsBotPermission } from './lark-send-permission'

// Sensitive tenant scope required by Feishu/Lark to receive all unmentioned group messages.
const GROUP_MSG_SCOPE = 'im:message.group_msg'

function isLarkGroupMsgPermissionError(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    error.code === 99991672 &&
    error.apiMessage.toLowerCase().includes(GROUP_MSG_SCOPE)
  )
}

function groupMsgStatusFromScopesResponse(raw: LarkRawRecord): LarkGroupMsgStatus {
  const scopes = asLarkRecord(raw.data)?.scopes
  if (!Array.isArray(scopes)) {
    return 'unknown'
  }
  let hasMatchingScope = false
  for (const entry of scopes) {
    const rec = asLarkRecord(entry)
    // Ignore user-only scopes so app tenant checks stay aligned with grantedLarkScopes.
    if (!rec || rec.scope_type === 'user' || asLarkString(rec.scope_name) !== GROUP_MSG_SCOPE) {
      continue
    }
    hasMatchingScope = true
    if (asLarkNumber(rec.grant_status) === 1) {
      return 'active'
    }
  }
  return hasMatchingScope ? 'pending_admin' : 'missing'
}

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
  let scopeGroupMsgStatus: LarkAccessProbeResult['groupMsgStatus'] = 'unknown'
  try {
    const rawScopes = await client.authedGet('/open-apis/application/v6/scopes')
    canSendReplies = await checkLarkSendAsBotPermission({ authedGet: async () => rawScopes })
    scopeGroupMsgStatus = groupMsgStatusFromScopesResponse(rawScopes)
  } catch (error) {
    if (isLarkAuthError(error)) {
      const failed = classifyProbeError(error, id)
      if (failed) {
        return failed
      }
    }
  }
  // Without a verified chat read, keep status='connected' (never block @mention setup) and never claim 'active'.
  const fallbackGroupMsgStatus: LarkAccessProbeResult['groupMsgStatus'] =
    scopeGroupMsgStatus === 'missing' || scopeGroupMsgStatus === 'pending_admin'
      ? scopeGroupMsgStatus
      : 'unknown'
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
            status: 'connected',
            ...id,
            groupMsgStatus: fallbackGroupMsgStatus,
            appEnabled: true
          })
    return result.status !== 'auth_error' && canSendReplies !== undefined
      ? { ...result, canSendReplies }
      : result
  }
  if (!sampleChat) {
    result = {
      status: 'connected',
      ...id,
      groupMsgStatus: fallbackGroupMsgStatus,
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
              status: 'connected',
              ...id,
              groupMsgStatus: fallbackGroupMsgStatus,
              appEnabled: true
            })
    }
  }
  return result.status !== 'auth_error' && canSendReplies !== undefined
    ? { ...result, canSendReplies }
    : result
}
