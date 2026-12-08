// Host-side setup & approval helpers for Feishu/Lark RPC methods (local and paired servers).
import { randomInt } from 'node:crypto'
import type {
  ConnectorLarkAppStatus,
  ConnectorLarkPerson,
  LarkRegion
} from '../../shared/connector-bot-lark-contract'
import type { Bot } from '../../shared/bot-types'
import type { LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'

const pairingCodesByApp = new Map<string, string>()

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
  const saved = await host.credentialStore.saveApp({
    appId: input.appId,
    appSecret: input.appSecret,
    region: input.region,
    botId: input.botId,
    ownerOpenId,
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
  await host.connectApp(saved)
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
