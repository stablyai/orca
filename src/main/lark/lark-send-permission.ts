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
// Feishu's receive-message docs: any one of these brings what other apps write in a group.
const HEAR_APPS_SCOPES = new Set([
  'im:message.group_at_msg.include_bot:readonly',
  'im:message.group_msg.include_bot:read',
  'im:message.group_bot_msg:readonly'
])
const SEND_SCOPE_IN_MSG = /(?:^|[\s,[\]('"])im:message(?::send(?:_as_bot)?)?(?:$|[\s,[\])'".])/

// Documented non-permission send/reply refusals that can never recover on retry:
// 230001 invalid request param; 230002 bot not in group; 230011 message recalled;
// 230013 bot has no availability to user; 232009 chat already dissolved.
const PERMANENT_SEND_CODES = new Set([230001, 230002, 230011, 230013, 232009])
const inFlightOutcomeWrites = new Map<string, number>()

export type LarkSendOutcome = 'sent' | 'missing_permission'

export function isLarkSendPermissionError(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    error.code === 99991672 &&
    SEND_SCOPE_IN_MSG.test(error.apiMessage.toLowerCase())
  )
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

type ScopeClient = { authedGet: (path: string) => Promise<LarkRawRecord> }

export const checkLarkSendAsBotPermission = (client: ScopeClient): Promise<boolean | undefined> =>
  holdsLarkScope(client, SEND_AS_BOT_SCOPES)

/** Whether the app may hear other apps in groups; undefined when Feishu/Lark didn't say. */
export const checkLarkHearsApps = (client: ScopeClient): Promise<boolean | undefined> =>
  holdsLarkScope(client, HEAR_APPS_SCOPES).catch(() => undefined)

/** Side-effect-free check via GET /open-apis/application/v6/scopes (requires no extra scopes). */
async function holdsLarkScope(
  client: ScopeClient,
  wanted: ReadonlySet<string>
): Promise<boolean | undefined> {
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
      return name !== undefined && wanted.has(name) && asLarkNumber(rec?.grant_status) === 1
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
  if (!app) {
    return
  }
  const next = outcome === 'sent'
  const active = inFlightOutcomeWrites.get(app.appId) ?? 0
  if (active === 0 && (next ? app.canSendReplies !== false : app.canSendReplies === false)) {
    return
  }
  inFlightOutcomeWrites.set(app.appId, active + 1)
  void updateMetadata(
    app.appId,
    { canSendReplies: next },
    (existing) =>
      existing.installationId === app.installationId &&
      (next ? existing.canSendReplies === false : existing.canSendReplies !== false)
  ).finally(() => {
    const remaining = (inFlightOutcomeWrites.get(app.appId) ?? 1) - 1
    if (remaining <= 0) {
      inFlightOutcomeWrites.delete(app.appId)
    } else {
      inFlightOutcomeWrites.set(app.appId, remaining)
    }
  })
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
