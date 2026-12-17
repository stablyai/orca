// Checks Feishu/Lark send-as-bot permission (GET /open-apis/application/v6/scopes) and classifies
// permanent outbound send refusals so the reply drainer stops retrying instead of looping forever.
import type { LarkAppCredential } from './lark-credential-store'
import {
  asLarkNumber,
  asLarkRecord,
  asLarkString,
  isLarkAuthError,
  isLarkTokenExpiredError,
  isLarkTransientError,
  LarkApiError,
  type LarkRawRecord
} from './lark-http-transport'

// Per Feishu send-message docs, any one of these three tenant scopes allows sending as an app.
const SEND_AS_BOT_SCOPES = new Set(['im:message:send_as_bot', 'im:message', 'im:message:send'])
const SEND_SCOPE_IN_MSG = /(?:^|[\s,[\]('"])im:message(?::send(?:_as_bot)?)?(?:$|[\s,[\])'".])/
const SEND_PATH = /^\/open-apis\/im\/v1\/messages(?:\/[^/]+\/reply)?$/

// Documented non-permission send/reply refusals that can never recover on retry:
// 230001 invalid request param; 230002 bot not in group; 230011 message recalled;
// 230013 bot has no availability to user; 232009 chat already dissolved.
const PERMANENT_SEND_CODES = new Set([230001, 230002, 230011, 230013, 232009])

export type LarkSendOutcome = 'sent' | 'missing_permission'

export function isLarkSendPermissionError(error: unknown): boolean {
  if (!(error instanceof LarkApiError)) {
    return false
  }
  return error.code === 99991672
    ? SEND_SCOPE_IN_MSG.test(error.apiMessage.toLowerCase())
    : error.code === 230027 && SEND_PATH.test(error.path)
}

export function isLarkPermanentSendFailure(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    !isLarkTransientError(error) &&
    !isLarkAuthError(error) &&
    !isLarkTokenExpiredError(error) &&
    (isLarkSendPermissionError(error) ||
      (error.code !== null && PERMANENT_SEND_CODES.has(error.code)))
  )
}

/** Side-effect-free check via GET /open-apis/application/v6/scopes (requires no extra scopes). */
export async function checkLarkSendAsBotPermission(client: {
  authedGet: (path: string) => Promise<LarkRawRecord>
}): Promise<boolean | undefined> {
  try {
    const scopes = asLarkRecord(
      (await client.authedGet('/open-apis/application/v6/scopes')).data
    )?.scopes
    if (!Array.isArray(scopes)) {
      return undefined
    }
    return scopes.some((entry) => {
      const rec = asLarkRecord(entry)
      const name = asLarkString(rec?.scope_name)
      return (
        name !== undefined && SEND_AS_BOT_SCOPES.has(name) && asLarkNumber(rec?.grant_status) === 1
      )
    })
  } catch (error) {
    if (isLarkAuthError(error)) {
      throw error
    }
    return undefined
  }
}

export function recordLarkSendOutcome(
  updateMetadata: (
    appId: string,
    patch: { canSendReplies: boolean },
    expected: (existing: LarkAppCredential) => boolean
  ) => Promise<unknown>,
  app: LarkAppCredential | undefined,
  outcome: LarkSendOutcome
): void {
  const next = outcome === 'sent'
  if (!app || (next ? app.canSendReplies !== false : app.canSendReplies === false)) {
    return
  }
  void updateMetadata(
    app.appId,
    { canSendReplies: next },
    (existing) => existing.installationId === app.installationId && existing.canSendReplies !== next
  )
}

export async function runLarkOutboxSend(ctx: {
  appId: string
  send: () => Promise<boolean>
  cleanup: () => Promise<void>
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
}): Promise<boolean> {
  try {
    if (await ctx.send()) {
      ctx.onSendOutcome?.(ctx.appId, 'sent')
    }
    return true
  } catch (error) {
    if (!isLarkPermanentSendFailure(error)) {
      throw error
    }
    if (isLarkSendPermissionError(error)) {
      ctx.onSendOutcome?.(ctx.appId, 'missing_permission')
    }
    console.warn('[lark-bridge] reply permanently refused; marking done', {
      appId: ctx.appId,
      code: error instanceof LarkApiError ? error.code : null,
      error
    })
    await ctx.cleanup()
    return true
  }
}
