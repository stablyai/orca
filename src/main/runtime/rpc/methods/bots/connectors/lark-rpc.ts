// What every `bots.lark.*` method shares: the Feishu/Lark host to run on and its result shapes.
import { botLarkApps, type BotLarkLink } from '../../../../../../shared/bot-types'
import {
  BOT_LARK_OFF,
  type ConnectorLarkResult
} from '../../../../../../shared/connector-bot-lark-contract'
import { createLocalConnectorRpc } from '../../../../../connector-cloud/local-connector-host-rpc'
import {
  LarkCredentialStore,
  type LarkAppCredentialInput
} from '../../../../../lark/lark-credential-store'
import type { LarkHostService } from '../../../../../lark/lark-host-service'
import { larkConnectorOn } from '../../../../../lark/lark-switch'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { botShareLocalConnectorAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
import type { RpcContext } from '../../../core'

export const ok = <T>(value: T): ConnectorLarkResult<T> => ({ ok: true, value })
export const fail = <T>(error: string): ConnectorLarkResult<T> => ({ ok: false, error })

/** Every app linked to the bot that holds `appId`; none when no bot links it. */
export const larkAppsLinkedWith = (ctx: RpcContext, appId: string): BotLarkLink[] =>
  ctx.runtime.parts.bots.records
    .list()
    .map(botLarkApps)
    .find((apps) => apps.some((app) => app.appId === appId)) ?? []

export const larkRpc = createLocalConnectorRpc<RpcContext, LarkHostService, LarkAppCredentialInput>(
  {
    offError: BOT_LARK_OFF,
    isEnabled: larkConnectorOn,
    getHost: (ctx) => ctx.runtime.parts.bots.larkHost,
    getLifecycle: (ctx) => ctx.runtime.parts.bots.larkHostLifecycle,
    isTeammate: (ctx) => botShareScopeOf(ctx) !== null,
    teammateAnswer: botShareLocalConnectorAnswer,
    overwriteCredentials: (filePath, cred) =>
      new LarkCredentialStore(filePath).overwriteWithApp(cred)
  }
)
