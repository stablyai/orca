// Host-side setup & approval helpers for Feishu/Lark RPC methods (local and paired servers).
import { randomUUID } from 'node:crypto'
import type {
  ConnectorLarkAppStatus,
  ConnectorLarkQrPollResult,
  ConnectorLarkQrStartResult,
  ConnectorLarkResult,
  LarkRegion
} from '../../shared/connector-bot-lark-contract'
import type { Bot } from '../../shared/bot-types'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import type { LarkHostService } from './lark-host-service'
import {
  beginLarkRegistration,
  pollLarkRegistration,
  type LarkRegistrationSession
} from './lark-register-client'
import { LarkRestClient } from './lark-rest-client'

type PendingQrEntry = {
  botId: string
  session: LarkRegistrationSession
  completed?: {
    clientId: string
    clientSecret: string
    region: LarkRegion
    ownerOpenId?: string
    ownerName?: string
    tenantName?: string
  }
}

const qrSessions = new Map<string, PendingQrEntry>()

function sweepExpiredQrSessions(now: number = Date.now()): void {
  for (const [id, entry] of qrSessions) {
    if (!entry.completed && now >= entry.session.expiresAt) {
      qrSessions.delete(id)
    }
  }
}

export async function startLarkQrSession(
  botId: string,
  botName: string,
  region: LarkRegion
): Promise<ConnectorLarkResult<ConnectorLarkQrStartResult>> {
  sweepExpiredQrSessions()
  try {
    const session = await beginLarkRegistration({ region, botName })
    const sessionId = randomUUID()
    qrSessions.set(sessionId, { botId, session })
    const expiresInSec = Math.max(1, Math.round((session.expiresAt - Date.now()) / 1_000))
    return {
      ok: true,
      value: {
        sessionId,
        verificationUriComplete: session.verificationUriComplete,
        intervalSec: session.intervalSec,
        expiresAt: session.expiresAt,
        expiresInSec,
        region: session.region
      }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'registration_failed' }
  }
}

export type SaveLarkAppOptions = {
  replaceUnreadable?: boolean
  deferConnect?: boolean
}

export async function pollLarkQrSession(
  host: LarkHostService,
  updateBotRecord: (
    botId: string,
    updater: (saved: Bot) => { larkApps: NonNullable<Bot['larkApps']> }
  ) => Promise<unknown>,
  sessionId: string,
  options?: SaveLarkAppOptions
): Promise<ConnectorLarkResult<ConnectorLarkQrPollResult>> {
  const pending = qrSessions.get(sessionId)
  if (!pending) {
    return { ok: true, value: { status: 'expired' } }
  }
  let completed = pending.completed
  if (!completed) {
    const polled = await pollLarkRegistration(pending.session)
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
        ownerOpenId: completed.ownerOpenId,
        ownerName: completed.ownerName,
        tenantName: completed.tenantName
      },
      options
    )
    if (res.status !== 'auth_error') {
      qrSessions.delete(sessionId)
    }
    return res.status === 'auth_error'
      ? { ok: true, value: { status: 'error', error: res.error } }
      : {
          ok: true,
          value: {
            status: res.status === 'pending_admin' ? 'pending_admin' : 'connected',
            app: res.app
          }
        }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'connect_failed' }
  }
}

export function cancelLarkQrSession(sessionId: string): void {
  qrSessions.delete(sessionId)
}

export function toLarkAppStatus(
  state: Awaited<ReturnType<LarkHostService['listAppStates']>>[number]
): ConnectorLarkAppStatus {
  return {
    appId: state.appId,
    region: state.region,
    botId: state.botId,
    ...(state.botName ? { botName: state.botName } : {}),
    ...(state.botOpenId ? { botOpenId: state.botOpenId } : {}),
    ...(state.tenantName ? { tenantName: state.tenantName } : {}),
    ...(state.ownerOpenId ? { ownerOpenId: state.ownerOpenId } : {}),
    ...(state.ownerName ? { ownerName: state.ownerName } : {}),
    ...(state.groupMsgStatus ? { groupMsgStatus: state.groupMsgStatus } : {}),
    wsState: state.wsState,
    ...(state.wsFailureReason ? { wsFailureReason: state.wsFailureReason } : {}),
    ...(state.pairingCode ? { pairingCode: state.pairingCode } : {}),
    ...(state.lastInboundMessageAt !== undefined
      ? { lastInboundMessageAt: state.lastInboundMessageAt }
      : {})
  }
}

export async function saveAndConnectLarkApp(
  host: LarkHostService,
  updateBotRecord: (
    botId: string,
    updater: (saved: Bot) => { larkApps: NonNullable<Bot['larkApps']> }
  ) => Promise<unknown>,
  input: {
    botId: string
    appId: string
    appSecret: string
    region: LarkRegion
    ownerOpenId?: string
    ownerName?: string
    tenantName?: string
    replaceAppId?: string
  },
  options?: SaveLarkAppOptions
): Promise<
  | { status: 'auth_error'; error: string }
  | {
      status: 'connected' | 'pending_admin' | 'pairing_needed'
      app: ConnectorLarkAppStatus
      pairingCode?: string
    }
> {
  // Secret rotation updates the existing app in place; changing the App ID requires Remove + Add.
  if (input.replaceAppId && input.replaceAppId !== input.appId) {
    throw new Error('app_id_mismatch')
  }
  const client = new LarkRestClient({
    appId: input.appId,
    appSecret: input.appSecret,
    region: input.region,
    ...(host.domainOverride ? { baseUrl: host.domainOverride } : {})
  })
  const probe = await client.probeAccess()
  if (probe.status === 'auth_error') {
    return { status: 'auth_error', error: 'invalid_credentials' }
  }
  let existing: Awaited<ReturnType<LarkHostService['credentialStore']['getApp']>> = null
  try {
    existing = await host.credentialStore.getApp(input.appId)
  } catch (error) {
    if (!(options?.replaceUnreadable && error instanceof CredentialDecryptionError)) {
      throw error
    }
  }
  const matched =
    existing && existing.botId === input.botId && existing.region === input.region ? existing : null
  const ownerOpenId =
    input.ownerOpenId ??
    matched?.ownerOpenId ??
    (await client.getApplicationCreator(input.appId))?.creatorId
  const tenantName = input.tenantName ?? matched?.tenantName
  const ownerName =
    input.ownerName ??
    (matched && ownerOpenId && matched.ownerOpenId === ownerOpenId ? matched.ownerName : undefined)
  const saved = await host.credentialStore.saveApp(
    {
      appId: input.appId,
      appSecret: input.appSecret,
      region: input.region,
      botId: input.botId,
      ownerOpenId,
      ownerName,
      tenantName,
      botOpenId: probe.botOpenId,
      botName: probe.botName,
      groupMsgStatus: probe.groupMsgStatus
    },
    options?.replaceUnreadable ? { replaceUnreadable: true } : undefined
  )
  await updateBotRecord(input.botId, (existing) => ({
    larkApps: [
      ...(existing.larkApps ?? []).filter((entry) => entry.appId !== saved.appId),
      {
        appId: saved.appId,
        region: saved.region,
        ...(saved.botName ? { botName: saved.botName } : {}),
        ...(saved.tenantName ? { tenantName: saved.tenantName } : {}),
        ...(saved.ownerOpenId ? { ownerOpenId: saved.ownerOpenId } : {}),
        ...(saved.ownerName ? { ownerName: saved.ownerName } : {})
      }
    ]
  }))
  if (options?.deferConnect) {
    return {
      status: probe.status,
      app: toLarkAppStatus({
        ...saved,
        wsState: 'disconnected',
        wsHistory: [],
        apiErrors: []
      })
    }
  }
  await host.connectAppWithRetry(saved)
  const pairingCode = !ownerOpenId ? host.router.ensurePairingCode(saved.appId) : undefined
  const states = await host.listAppStates(input.botId)
  const app = toLarkAppStatus(
    states.find((s) => s.appId === saved.appId) ?? {
      ...saved,
      wsState: host.wsManager.getConnectionState(saved.appId),
      wsHistory: [],
      apiErrors: [],
      ...(pairingCode ? { pairingCode } : {})
    }
  )
  return pairingCode
    ? { status: 'pairing_needed', app, pairingCode }
    : { status: probe.status, app }
}
