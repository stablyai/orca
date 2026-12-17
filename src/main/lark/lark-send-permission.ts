// Checks Feishu/Lark send-as-bot permission (GET /open-apis/application/v6/scopes) and classifies
// permanent outbound send refusals so the reply drainer stops retrying instead of looping forever.
import type { LarkCard2 } from './lark-cards'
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
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { updateOrRecallStatusCard, type ClaimedLarkStatusCard } from './lark-status-cards'

const SEND_AS_BOT_SCOPES = new Set(['im:message:send_as_bot', 'im:message'])

// Documented Feishu/Lark send refusals that will not recover on retry:
// 99991672/99991668/99991679 missing/denied scope; 230001 invalid chat/param; 230002 bot not in
// chat; 230004/230006/230011 unavailable or withdrawn; 230013 user out of bot availability;
// 230020/230027 chat dissolved or no send permission in chat.
const PERMANENT_SEND_CODES = new Set([
  99991672, 99991679, 99991668, 230001, 230002, 230004, 230006, 230011, 230013, 230020, 230027
])

export type LarkSendOutcome = 'sent' | 'missing_permission'

export function isLarkSendPermissionError(error: unknown): boolean {
  if (!(error instanceof LarkApiError) || error.code !== 99991672) {
    return false
  }
  const msg = error.apiMessage.toLowerCase()
  return (
    msg.includes('im:message:send_as_bot') ||
    (error.path.startsWith('/open-apis/im/v1/messages') && !msg.includes('im:message.group_msg'))
  )
}

export function isLarkPermanentSendFailure(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    !isLarkTransientError(error) &&
    !isLarkAuthError(error) &&
    !isLarkTokenExpiredError(error) &&
    (error.httpStatus === 403 ||
      error.httpStatus === 404 ||
      (error.code !== null && PERMANENT_SEND_CODES.has(error.code)))
  )
}

/** Side-effect-free check via GET /open-apis/application/v6/scopes (requires no extra scopes). */
export async function checkLarkSendAsBotPermission(client: {
  authedGet: (path: string) => Promise<LarkRawRecord>
}): Promise<boolean | undefined> {
  try {
    const raw = await client.authedGet('/open-apis/application/v6/scopes')
    const scopes = asLarkRecord(raw.data)?.scopes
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

type SendPermissionHost = {
  getRestClient: (appId: string) => { authedGet: (path: string) => Promise<LarkRawRecord> } | null
  updateAppMetadata: (
    appId: string,
    patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret' | 'installationId'>>,
    expected?: (existing: LarkAppCredential) => boolean
  ) => Promise<LarkAppCredential | null>
}

export function recordLarkSendOutcome(
  host: Pick<SendPermissionHost, 'updateAppMetadata'>,
  app: LarkAppCredential | undefined,
  outcome: LarkSendOutcome
): void {
  const next = outcome === 'sent'
  if (!app || (next ? app.canSendReplies !== false : app.canSendReplies === false)) {
    return
  }
  void host.updateAppMetadata(
    app.appId,
    { canSendReplies: next },
    (existing) => existing.installationId === app.installationId && existing.canSendReplies !== next
  )
}

/** Connect-time check: only persists when missing or clearing a previously missing state. */
export async function recheckLarkSendPermission(
  host: SendPermissionHost,
  app: LarkAppCredential
): Promise<void> {
  const client = host.getRestClient(app.appId)
  if (!client) {
    return
  }
  try {
    const granted = await checkLarkSendAsBotPermission(client)
    if (granted === undefined) {
      return
    }
    if (granted === false || (granted === true && app.canSendReplies === false)) {
      await host.updateAppMetadata(
        app.appId,
        { canSendReplies: granted },
        (existing) =>
          existing.installationId === app.installationId &&
          existing.canSendReplies === app.canSendReplies
      )
    }
  } catch {
    // Best-effort; runtime send refusal or Check again will catch it.
  }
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

export function trackDirectLarkSend(
  promise: Promise<string | undefined>,
  appId: string,
  markdown: string,
  recordSent: (sentId: string | undefined, text: string) => void,
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
): Promise<void> {
  return promise
    .then((sentId) => {
      recordSent(sentId, markdown)
      onSendOutcome?.(appId, 'sent')
    })
    .catch((err: unknown) => {
      if (isLarkSendPermissionError(err)) {
        onSendOutcome?.(appId, 'missing_permission')
      }
      console.warn('[lark-bridge] direct turn-end delivery failed', err)
    })
}

export function buildLarkStatusCardUpdater(
  client: LarkRestClient,
  stateStore: LarkStateStore,
  appId: string,
  answerDeliveryId: string,
  claimed: ClaimedLarkStatusCard | undefined
): ((card: LarkCard2) => Promise<boolean>) | undefined {
  if (!claimed) {
    return undefined
  }
  return claimed.alreadyPatched
    ? async () => {
        await stateStore.flush({ throwOnError: true })
        return true
      }
    : (card: LarkCard2) =>
        updateOrRecallStatusCard(client, stateStore, appId, claimed.messageId, card, {
          answerDeliveryId,
          releaseClaim: claimed.release
        })
}
