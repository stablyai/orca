// Status projection for a WeCom bot installation, shared by host RPCs and owner queries.
import { botWeComBots, type Bot } from '#shared/bot-types'
import type { ConnectorWeComBotStatus } from '#shared/connector-bot-wecom-contract'
import type { ManagedWeComBot } from './wecom-managed-bot'
import type { WeComBotCredential } from './wecom-credential-store'
import type { WeComPairingCodes } from './wecom-pairing'

export type WeComStatusSource = {
  credentialsCache: ReadonlyMap<string, WeComBotCredential>
  managed: ReadonlyMap<string, ManagedWeComBot>
  pairing: Pick<WeComPairingCodes, 'ensure'>
  findOrcaBot(botId: string | undefined): Bot | undefined
}

export function toWeComBotStatus(
  source: WeComStatusSource,
  botWid: string,
  credOverride?: WeComBotCredential
): ConnectorWeComBotStatus {
  const cred = credOverride ?? source.credentialsCache.get(botWid)
  const entry = source.managed.get(botWid)
  const bot = source.findOrcaBot(cred?.botId)
  const link = bot ? botWeComBots(bot).find((w) => w.wecomBotId === botWid) : undefined
  const ownerUserId = cred?.ownerUserId ?? link?.ownerWeComUserId
  return {
    wecomBotId: botWid,
    botId: cred?.botId ?? bot?.id ?? '',
    ...(cred?.botName || link?.botName || bot?.name
      ? { botName: cred?.botName ?? link?.botName ?? bot?.name }
      : {}),
    ...(ownerUserId ? { ownerWeComUserId: ownerUserId } : {}),
    ...(cred?.ownerName || link?.ownerName
      ? { ownerName: cred?.ownerName ?? link?.ownerName }
      : {}),
    connectionState: entry?.connectionState ?? 'disconnected',
    ...(entry?.lastError ? { lastError: entry.lastError } : {}),
    ...(entry?.lastInboundMessageAt !== undefined
      ? { lastInboundMessageAt: entry.lastInboundMessageAt }
      : {}),
    ...(!ownerUserId && cred ? { pairingCode: source.pairing.ensure(botWid) } : {})
  }
}
