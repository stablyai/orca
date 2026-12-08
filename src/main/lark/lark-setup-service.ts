// Host-side setup & approval helpers for Feishu/Lark RPC methods (local and paired servers).
import { randomInt, randomUUID } from 'node:crypto'
import type {
  ConnectorLarkAppStatus,
  ConnectorLarkPerson,
  ConnectorLarkQrPollResult,
  ConnectorLarkQrStartResult,
  ConnectorLarkResult,
  LarkRegion
} from '../../shared/connector-bot-lark-contract'
import type { Bot } from '../../shared/bot-types'
import type { LarkHostService } from './lark-host-service'
import { asLarkRecord, asLarkString } from './lark-http-transport'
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
const pairingCodesByApp = new Map<string, string>()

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

export async function pollLarkQrSession(
  host: LarkHostService,
  updateBotRecord: (
    botId: string,
    updater: (saved: Bot) => { larkApps: NonNullable<Bot['larkApps']> }
  ) => Promise<unknown>,
  sessionId: string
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
    const res = await saveAndConnectLarkApp(host, updateBotRecord, {
      botId: pending.botId,
      appId: completed.clientId,
      appSecret: completed.clientSecret,
      region: completed.region,
      ownerOpenId: completed.ownerOpenId,
      ownerName: completed.ownerName,
      tenantName: completed.tenantName
    })
    qrSessions.delete(sessionId)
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

async function fetchTenantName(client: LarkRestClient): Promise<string | undefined> {
  try {
    const res = await client.authedGet('/open-apis/tenant/v2/tenant/query')
    return asLarkString(asLarkRecord(asLarkRecord(res.data)?.tenant)?.name)
  } catch {
    return undefined
  }
}

async function fetchUserName(client: LarkRestClient, openId: string): Promise<string | undefined> {
  try {
    const res = await client.authedGet(
      `/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`
    )
    return asLarkString(asLarkRecord(asLarkRecord(res.data)?.user)?.name)
  } catch {
    return undefined
  }
}

export function getLarkPairingCode(appId: string): string | undefined {
  return pairingCodesByApp.get(appId)
}

export function clearLarkPairingCode(appId: string): void {
  pairingCodesByApp.delete(appId)
}

export function toLarkAppStatus(
  state: Awaited<ReturnType<LarkHostService['listAppStates']>>[number]
): ConnectorLarkAppStatus {
  const pairingCode = pairingCodesByApp.get(state.appId)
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
    ...(pairingCode ? { pairingCode } : {})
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
  }
): Promise<
  | { status: 'auth_error'; error: string }
  | {
      status: 'connected' | 'pending_admin' | 'pairing_needed'
      app: ConnectorLarkAppStatus
      pairingCode?: string
    }
> {
  const client = new LarkRestClient({
    appId: input.appId,
    appSecret: input.appSecret,
    region: input.region
  })
  const probe = await client.probeAccess()
  if (probe.status === 'auth_error') {
    return { status: 'auth_error', error: 'invalid_credentials' }
  }
  const ownerOpenId =
    input.ownerOpenId ?? (await client.getApplicationCreator(input.appId))?.creatorId
  const [tenantName, ownerName] = await Promise.all([
    input.tenantName ? Promise.resolve(input.tenantName) : fetchTenantName(client),
    input.ownerName
      ? Promise.resolve(input.ownerName)
      : ownerOpenId
        ? fetchUserName(client, ownerOpenId)
        : Promise.resolve(undefined)
  ])
  const saved = await host.credentialStore.saveApp({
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
  })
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
  await host.connectAppWithRetry(saved)
  let pairingCode: string | undefined
  if (!ownerOpenId) {
    pairingCode = String(randomInt(100_000, 1_000_000))
    pairingCodesByApp.set(saved.appId, pairingCode)
    host.router.setPairingCode(saved.appId, pairingCode)
  }
  const states = await host.listAppStates(input.botId)
  const app = toLarkAppStatus(
    states.find((s) => s.appId === saved.appId) ?? {
      ...saved,
      wsState: host.wsManager.getConnectionState(saved.appId),
      wsHistory: [],
      apiErrors: []
    }
  )
  return pairingCode
    ? { status: 'pairing_needed', app, pairingCode }
    : { status: probe.status, app }
}

export async function listLarkCandidatePeople(
  host: LarkHostService,
  appId: string,
  query: string
): Promise<ConnectorLarkPerson[]> {
  const byId = new Map<string, string>()
  for (const seen of host.stateStore.listSeenPeople(appId)) {
    byId.set(seen.openId, seen.name || seen.openId)
  }
  const client = host.getRestClient(appId)
  if (client) {
    try {
      const chats = await client.listChats({ pageSize: 20 })
      for (const chat of chats.items) {
        const members = await client.listChatMembers(chat.chatId, { pageSize: 100 })
        for (const member of members.items) {
          byId.set(member.openId, member.name)
        }
      }
    } catch {
      // Keep locally seen people if chat listing fails.
    }
  }
  const needle = query.trim().toLowerCase()
  return [...byId.entries()]
    .map(([openId, name]) => ({ openId, name }))
    .filter(
      (p) =>
        !needle || p.name.toLowerCase().includes(needle) || p.openId.toLowerCase().includes(needle)
    )
}
