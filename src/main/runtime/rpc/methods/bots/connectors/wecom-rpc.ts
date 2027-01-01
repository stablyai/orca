import { botWeComBots, type Bot } from '#shared/bot-types'
import {
  BOT_WECOM_BOT_ID_IN_USE,
  BOT_WECOM_OFF,
  type ConnectorWeComConnectResult,
  type ConnectorWeComResult
} from '#shared/connector-bot-wecom-contract'
import { createLocalConnectorRpc } from '../../../../../connector-cloud/local-connector-host-rpc'
import {
  WeComCredentialStore,
  type WeComBotCredentialInput
} from '../../../../../wecom/wecom-credential-store'
import type { WeComHostApi } from '../../../../../wecom/wecom-host-api'
import { wecomUnlinkEdit } from '../../../../../wecom/wecom-link-record'
import { wecomConnectorOn } from '../../../../../wecom/wecom-switch'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { botShareLocalConnectorAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
import type { RpcContext } from '../../../core'

export const ok = <T>(value: T): ConnectorWeComResult<T> => ({ ok: true, value })
export const fail = <T>(error: string): ConnectorWeComResult<T> => ({ ok: false, error })

export const wecomRpc = createLocalConnectorRpc<RpcContext, WeComHostApi, WeComBotCredentialInput>({
  offError: BOT_WECOM_OFF,
  isEnabled: wecomConnectorOn,
  getHost: (ctx) => ctx.runtime.parts.bots.wecomHost,
  getLifecycle: (ctx) => ctx.runtime.parts.bots.wecomHostLifecycle,
  isTeammate: (ctx) => botShareScopeOf(ctx) !== null,
  teammateAnswer: botShareLocalConnectorAnswer,
  overwriteCredentials: (filePath, cred) =>
    new WeComCredentialStore(filePath).overwriteWithBot(cred)
})

export type WeComConnectHost =
  | WeComHostApi
  | ((cred: WeComBotCredentialInput) => Promise<WeComHostApi>)

export async function connectWeComWithCredentials(p: {
  host: WeComConnectHost
  allBots: readonly Pick<Bot, 'id' | 'wecomBots'>[]
  bot: Pick<Bot, 'id' | 'wecomBots'>
  botWid: string
  secret: string
  wsUrl?: string
  replaceBotWid?: string
  shouldProceed?: () => boolean
}): Promise<ConnectorWeComConnectResult> {
  if (p.replaceBotWid && !botWeComBots(p.bot).some((b) => b.wecomBotId === p.replaceBotWid)) {
    return { status: 'auth_error', error: 'wecom_not_connected' }
  }
  const usedByOtherBot = p.allBots.some(
    (b) => b.id !== p.bot.id && botWeComBots(b).some((w) => w.wecomBotId === p.botWid)
  )
  if (usedByOtherBot) {
    return { status: 'auth_error', error: BOT_WECOM_BOT_ID_IN_USE }
  }
  if (p.shouldProceed && !p.shouldProceed()) {
    return { status: 'auth_error', error: 'denied' }
  }
  const activeHost =
    typeof p.host === 'function'
      ? await p.host({ botWid: p.botWid, botId: p.bot.id, secret: p.secret })
      : p.host
  if (p.shouldProceed && !p.shouldProceed()) {
    return { status: 'auth_error', error: 'denied' }
  }
  return activeHost.connectWithCredentials(
    {
      botId: p.bot.id,
      botWid: p.botWid,
      secret: p.secret,
      ...(p.wsUrl ? { wsUrl: p.wsUrl } : {}),
      ...(p.replaceBotWid ? { replaceBotWid: p.replaceBotWid } : {})
    },
    p.shouldProceed ? { shouldProceed: p.shouldProceed } : undefined
  )
}

export async function disconnectWeComBot(
  host: Pick<WeComHostApi, 'detachBot' | 'getCredential'>,
  updateBot: (botId: string, updater: (saved: Bot) => Partial<Bot>) => Promise<unknown>,
  botId: string,
  botWid: string
): Promise<void> {
  const cred = await host.getCredential(botWid)
  if (!cred || cred.botId === botId) {
    await host.detachBot(botWid)
  }
  await updateBot(botId, (saved) => wecomUnlinkEdit(saved, botWid))
}
