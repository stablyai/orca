// Tenant, owner, and actor display-name resolution plus owner-pairing completion for Feishu/Lark.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkOwnerPairedMetadata } from './lark-host-service-types'
import { asLarkRecord, asLarkString } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

export async function fetchLarkTenantName(client: LarkRestClient): Promise<string | undefined> {
  try {
    const res = await client.authedGet('/open-apis/tenant/v2/tenant/query')
    return asLarkString(asLarkRecord(asLarkRecord(res.data)?.tenant)?.name)
  } catch {
    return undefined
  }
}

export async function fetchLarkUserName(
  client: LarkRestClient,
  openId: string
): Promise<string | undefined> {
  try {
    const res = await client.authedGet(
      `/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`
    )
    return asLarkString(asLarkRecord(asLarkRecord(res.data)?.user)?.name)
  } catch {
    return undefined
  }
}

export async function resolveLarkActorName(
  appId: string,
  openId: string,
  ctx: {
    app: LarkAppCredential | undefined
    bots: readonly Bot[]
    stateStore: LarkStateStore
    client: LarkRestClient | undefined
    now: number
  }
): Promise<string> {
  const { app, bots, stateStore, client, now } = ctx
  if (app?.ownerOpenId === openId && app.ownerName) {
    return app.ownerName
  }
  const bot = app ? bots.find((b) => b.id === app.botId) : undefined
  const member = bot?.members.find(
    (m) => botMemberSource(m) === 'lark' && m.workspaceId === appId && m.id === openId
  )
  if (member?.name && member.name !== openId) {
    return member.name
  }
  const seen = stateStore.listSeenPeople(appId).find((p) => p.openId === openId)
  if (seen?.name && seen.name !== openId) {
    return seen.name
  }
  const fetched = client ? await fetchLarkUserName(client, openId) : undefined
  if (fetched && fetched !== openId) {
    stateStore.recordSeenPerson(appId, openId, fetched, now)
    return fetched
  }
  return app?.ownerOpenId === openId ? 'the owner' : 'a member'
}

export async function completeLarkOwnerPairing(
  host: {
    stateStore: LarkStateStore
    getRestClient: (appId: string) => LarkRestClient | null
    updateAppMetadata: (
      appId: string,
      patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret'>>
    ) => Promise<LarkAppCredential | null>
  },
  app: LarkAppCredential,
  ownerOpenId: string,
  chatId: string,
  onOwnerPaired?: (
    botId: string,
    appId: string,
    ownerOpenId: string,
    metadata?: LarkOwnerPairedMetadata
  ) => Promise<void>,
  now: number = Date.now()
): Promise<void> {
  const client = host.getRestClient(app.appId)
  const [probe, tenantName, ownerName] = await Promise.all([
    client?.probeAccess().catch(() => null) ?? Promise.resolve(null),
    app.tenantName
      ? Promise.resolve(app.tenantName)
      : client
        ? fetchLarkTenantName(client)
        : Promise.resolve(undefined),
    client ? fetchLarkUserName(client, ownerOpenId) : Promise.resolve(undefined)
  ])
  const updated = await host.updateAppMetadata(app.appId, {
    ownerOpenId,
    ...(ownerName ? { ownerName } : {}),
    ...(tenantName ? { tenantName } : {}),
    ...(probe && probe.status !== 'auth_error'
      ? {
          groupMsgStatus: probe.groupMsgStatus,
          ...(probe.botOpenId ? { botOpenId: probe.botOpenId } : {}),
          ...(probe.botName ? { botName: probe.botName } : {})
        }
      : {})
  })
  // App was disconnected/deleted while probes were in flight: do not restore seen state or confirm.
  if (!updated) {
    return
  }
  if (ownerName) {
    host.stateStore.recordSeenPerson(app.appId, ownerOpenId, ownerName, now)
  }
  const botName = probe?.botName ?? app.botName
  await onOwnerPaired?.(app.botId, app.appId, ownerOpenId, {
    ...(ownerName ? { ownerName } : {}),
    ...(tenantName ? { tenantName } : {}),
    ...(botName ? { botName } : {})
  })
  await host
    .getRestClient(app.appId)
    ?.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: chatId,
      msgType: 'text',
      content: JSON.stringify({ text: 'Owner linked. You can message me here anytime.' })
    })
    .catch(() => undefined)
}
