// Checks Feishu/Lark send-as-bot permission (GET /open-apis/application/v6/scopes) and classifies
// permanent outbound send refusals so the reply drainer stops retrying instead of looping forever.
import type { LarkGroupMsgStatus } from '../../shared/connector-bot-lark-contract'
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
// Sensitive tenant scope required by Feishu/Lark to receive all unmentioned group messages.
const GROUP_MSG_SCOPES = new Set(['im:message.group_msg'])
// Feishu's receive-message docs: any one of these brings what other apps write in a group.
const HEAR_APPS_SCOPES = new Set([
  'im:message.group_at_msg.include_bot:readonly',
  'im:message.group_msg.include_bot:read',
  'im:message.group_bot_msg:readonly'
])
const SEND_SCOPE_IN_MSG = /(?:^|[\s,[\]('"])im:message(?::send(?:_as_bot)?)?(?:$|[\s,[\])'".])/

// Refusals that Lark's send and reply docs tie to the message or its place, so a retry gets the same:
// https://open.feishu.cn/document/server-docs/im-v1/message/reply
const PERMANENT_SEND_CODES = new Set([
  230001, // invalid request parameter
  230002, // bot not in the group
  230011, // message recalled
  230013, // bot not available to the user
  230019, // topic does not exist
  230022, // sensitive content
  230025, // content too long
  230028, // content failed the data-loss audit
  230029, // user has resigned
  230034, // invalid receive_id
  230038, // direct chat across organizations
  230050, // message not visible to the bot
  230054, // message type not allowed in this chat
  230075, // encrypted chat
  230099, // card content refused; an answer was already tried as text
  230111, // message about to self-destruct
  232009 // chat dissolved
])
// Refusals that pass on their own: 230020 frequency limit; 230049 message is still being sent.
const PASSING_SEND_CODES = new Set([230020, 230049])
const inFlightOutcomeWrites = new Map<string, number>()

export type LarkSendOutcome = 'sent' | 'missing_permission'

export function isLarkSendPermissionError(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    error.code === 99991672 &&
    SEND_SCOPE_IN_MSG.test(error.apiMessage.toLowerCase())
  )
}

export function isLarkGroupMsgPermissionError(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    error.code === 99991672 &&
    error.apiMessage.toLowerCase().includes('im:message.group_msg')
  )
}

const hasLarkRefusalCode = (error: unknown): error is LarkApiError & { code: number } =>
  error instanceof LarkApiError &&
  error.code !== null &&
  !isLarkTransientError(error) &&
  !isLarkAuthError(error) &&
  !isLarkTokenExpiredError(error)

export const isLarkPermanentSendFailure = (error: unknown): boolean =>
  hasLarkRefusalCode(error) &&
  (isLarkSendPermissionError(error) || PERMANENT_SEND_CODES.has(error.code))

/** A refusal likely to last until someone changes a setting, or one Orca doesn't know. */
export const isLarkLastingRefusal = (error: unknown): boolean =>
  hasLarkRefusalCode(error) && !PASSING_SEND_CODES.has(error.code)

type ScopeClient = { authedGet: (path: string) => Promise<LarkRawRecord> }

export const checkLarkSendAsBotPermission = (client: ScopeClient): Promise<boolean | undefined> =>
  holdsLarkScope(client, SEND_AS_BOT_SCOPES)

/** Reads both send-as-bot and group-message scope status from one GET /application/v6/scopes call. */
export async function checkLarkAppScopes(client: ScopeClient): Promise<{
  canSendReplies?: boolean
  groupMsgStatus: LarkGroupMsgStatus
}> {
  const scopes = await readLarkScopes(client)
  if (!scopes) {
    return { groupMsgStatus: 'unknown' }
  }
  const canSendReplies = scopes.some(
    (entry) => SEND_AS_BOT_SCOPES.has(entry.name) && entry.grantStatus === 1
  )
  const groupMatches = scopes.filter((entry) => GROUP_MSG_SCOPES.has(entry.name))
  const groupMsgStatus: LarkGroupMsgStatus = groupMatches.some((entry) => entry.grantStatus === 1)
    ? 'active'
    : groupMatches.length > 0
      ? 'pending_admin'
      : 'missing'
  return { canSendReplies, groupMsgStatus }
}

/** Whether the app may hear other apps in groups; undefined when Feishu/Lark didn't say. */
export const checkLarkHearsApps = (client: ScopeClient): Promise<boolean | undefined> =>
  holdsLarkScope(client, HEAR_APPS_SCOPES).catch(() => undefined)

/** Side-effect-free check via GET /open-apis/application/v6/scopes (requires no extra scopes). */
async function readLarkScopes(
  client: ScopeClient
): Promise<{ name: string; grantStatus: number | null }[] | null> {
  try {
    const scopes = asLarkRecord(
      (await client.authedGet('/open-apis/application/v6/scopes')).data
    )?.scopes
    if (!Array.isArray(scopes)) {
      return null
    }
    const parsed: { name: string; grantStatus: number | null }[] = []
    for (const entry of scopes) {
      const rec = asLarkRecord(entry)
      const name = asLarkString(rec?.scope_name)
      if (name !== undefined) {
        parsed.push({ name, grantStatus: asLarkNumber(rec?.grant_status) ?? null })
      }
    }
    return parsed
  } catch (error) {
    if (isLarkAuthError(error)) {
      throw error
    }
    return null
  }
}

async function holdsLarkScope(
  client: ScopeClient,
  wanted: ReadonlySet<string>
): Promise<boolean | undefined> {
  const scopes = await readLarkScopes(client)
  return scopes
    ? scopes.some((entry) => wanted.has(entry.name) && entry.grantStatus === 1)
    : undefined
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
