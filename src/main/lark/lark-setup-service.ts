// QR scan-to-create sessions for Feishu/Lark setup (the app itself is saved by lark-app-connect).
import { randomUUID } from 'node:crypto'
import type {
  ConnectorLarkQrPollResult,
  ConnectorLarkQrStartResult,
  ConnectorLarkResult,
  LarkGroupMode,
  LarkRegion
} from '../../shared/connector-bot-lark-contract'
import { larkGroupMode } from '../../shared/connector-bot-lark-contract'
import type { LarkCredentialRecovery, UpdateBotRecord } from './lark-app-connect'
import { saveAndConnectLarkApp } from './lark-app-connect'
import type { LarkHostService } from './lark-host-service'
import {
  beginLarkRegistration,
  pollLarkRegistration,
  type LarkRegistrationSession
} from './lark-register-client'

export { saveAndConnectLarkApp, toLarkAppStatus } from './lark-app-connect'
export type { LarkCredentialRecovery } from './lark-app-connect'

type QrPollResult = ConnectorLarkResult<ConnectorLarkQrPollResult>

type PendingQrEntry = {
  botId: string
  groupMode: LarkGroupMode
  session: LarkRegistrationSession
  controller: AbortController
  inFlight?: Promise<QrPollResult>
  completed?: {
    clientId: string
    clientSecret: string
    region: LarkRegion
    groupMode: LarkGroupMode
    ownerOpenId?: string
    ownerName?: string
    tenantName?: string
  }
}

const qrSessions = new Map<string, PendingQrEntry>()

function sweepExpiredQrSessions(now: number = Date.now()): void {
  for (const [id, entry] of qrSessions) {
    if (!entry.completed && now >= entry.session.expiresAt) {
      cancelLarkQrSession(id)
    }
  }
}

export async function startLarkQrSession(
  botId: string,
  botName: string,
  region: LarkRegion,
  /** Omitted by an older client: the registration keeps the pre-mode group-read request. */
  groupMode?: LarkGroupMode
): Promise<ConnectorLarkResult<ConnectorLarkQrStartResult>> {
  sweepExpiredQrSessions()
  try {
    const session = await beginLarkRegistration({ region, botName, groupMode })
    const sessionId = randomUUID()
    const requestedMode = larkGroupMode(groupMode)
    qrSessions.set(sessionId, {
      botId,
      groupMode: requestedMode,
      session,
      controller: new AbortController()
    })
    const expiresInSec = Math.max(1, Math.round((session.expiresAt - Date.now()) / 1_000))
    return {
      ok: true,
      value: {
        sessionId,
        verificationUriComplete: session.verificationUriComplete,
        intervalSec: session.intervalSec,
        expiresAt: session.expiresAt,
        expiresInSec,
        region: session.region,
        // The renderer's single source of truth for what this request asked for.
        groupMode: requestedMode
      }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'registration_failed' }
  }
}

export async function pollLarkQrSession(
  host: LarkHostService | null,
  updateBotRecord: UpdateBotRecord,
  sessionId: string,
  recovery?: LarkCredentialRecovery
): Promise<QrPollResult> {
  const pending = qrSessions.get(sessionId)
  if (!pending) {
    return { ok: true, value: { status: 'expired' } }
  }
  // A retried RPC can overlap the original poll, including while it saves credentials.
  pending.inFlight ??= pollQrOnce(host, updateBotRecord, sessionId, pending, recovery).finally(
    () => {
      delete pending.inFlight
    }
  )
  return pending.inFlight
}

async function pollQrOnce(
  host: LarkHostService | null,
  updateBotRecord: UpdateBotRecord,
  sessionId: string,
  pending: PendingQrEntry,
  recovery?: LarkCredentialRecovery
): Promise<QrPollResult> {
  const { signal } = pending.controller
  let completed = pending.completed
  if (!completed) {
    const polled = await pollLarkRegistration(pending.session)
    if (signal.aborted) {
      return { ok: true, value: { status: 'expired' } }
    }
    if (polled.status === 'domain_switched') {
      pending.session = { ...pending.session, region: polled.region }
      return { ok: true, value: polled }
    }
    if (polled.status === 'pending') {
      return { ok: true, value: polled }
    }
    if (polled.status !== 'completed') {
      qrSessions.delete(sessionId)
      return { ok: true, value: polled }
    }
    completed = {
      clientId: polled.clientId,
      clientSecret: polled.clientSecret,
      region: polled.region,
      groupMode: pending.groupMode,
      ownerOpenId: polled.ownerOpenId,
      ownerName: polled.ownerName,
      tenantName: polled.tenantName
    }
    pending.completed = completed
  }
  try {
    const res = await saveAndConnectLarkApp(
      host,
      updateBotRecord,
      {
        botId: pending.botId,
        appId: completed.clientId,
        appSecret: completed.clientSecret,
        region: completed.region,
        groupMode: completed.groupMode,
        ownerOpenId: completed.ownerOpenId,
        ownerName: completed.ownerName,
        tenantName: completed.tenantName
      },
      recovery,
      signal
    )
    if (res.status !== 'auth_error') {
      qrSessions.delete(sessionId)
    }
    if (res.status === 'auth_error') {
      return { ok: true, value: { status: 'error', error: res.error } }
    }
    if (res.status === 'stale') {
      return {
        ok: true,
        value: {
          status: 'error',
          error: res.reason === 'removed' ? 'app_not_found' : 'app_already_linked'
        }
      }
    }
    return {
      ok: true,
      value: {
        status: res.status === 'pending_admin' ? 'pending_admin' : 'connected',
        app: res.app
      }
    }
  } catch (error) {
    if (signal.aborted && error === signal.reason) {
      return { ok: true, value: { status: 'expired' } }
    }
    return { ok: false, error: error instanceof Error ? error.message : 'connect_failed' }
  }
}

export function cancelLarkQrSession(sessionId: string): void {
  qrSessions.get(sessionId)?.controller.abort()
  qrSessions.delete(sessionId)
}
