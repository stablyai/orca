// Local actor display-name resolution (no extra Lark scopes) and owner-pairing completion.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkOwnerPairedMetadata } from './lark-host-service-types'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

/** Resolves a display name from local metadata/chat-member data only; never returns a raw open_id. */
export function resolveLarkActorName(
  appId: string,
  openId: string,
  ctx: {
    app: LarkAppCredential | undefined
    bots: readonly Bot[]
    stateStore: LarkStateStore
  }
): string {
  const { app, bots, stateStore } = ctx
  if (app?.ownerOpenId === openId && app.ownerName && app.ownerName !== openId) {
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
  return app?.ownerOpenId === openId ? 'the owner' : 'a member'
}

export async function completeLarkOwnerPairing(
  host: {
    getRestClient: (appId: string) => LarkRestClient | null
    updateAppMetadata: (
      appId: string,
      patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret' | 'installationId'>>,
      expected?: (existing: LarkAppCredential) => boolean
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
  ) => Promise<void>
): Promise<void> {
  const probe = await host
    .getRestClient(app.appId)
    ?.probeAccess()
    .catch(() => null)
  const updated = await host.updateAppMetadata(
    app.appId,
    {
      ownerOpenId,
      ownerChatId: chatId,
      ...(probe && probe.status !== 'auth_error'
        ? {
            groupMsgStatus: probe.groupMsgStatus,
            ...(probe.appEnabled !== undefined ? { appEnabled: probe.appEnabled } : {}),
            ...(probe.botOpenId ? { botOpenId: probe.botOpenId } : {}),
            ...(probe.botName ? { botName: probe.botName } : {})
          }
        : {})
    },
    (existing) =>
      existing.installationId === app.installationId &&
      existing.botId === app.botId &&
      existing.appSecret === app.appSecret &&
      existing.region === app.region &&
      !existing.ownerOpenId
  )
  // App was disconnected, replaced, or already paired while probing: skip confirmation and agent update.
  if (!updated) {
    return
  }
  const botName = probe?.botName ?? app.botName
  await onOwnerPaired?.(app.botId, app.appId, ownerOpenId, botName ? { botName } : undefined)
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
