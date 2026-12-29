// Whether a waiting Feishu/Lark message may still start: its connection and its sender's role as they are now.
import {
  localGroupAllowed,
  localSenderRole,
  type SenderRole
} from '../local-connectors/sender-role'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkRoutedMessage, LarkRouterDeps } from './lark-router-types'

type Connections = Pick<LarkRouterDeps, 'getApp' | 'getBot'>

/** Null once the app was disconnected, even if it was connected anew since. */
export function larkConnectionNow(deps: Connections, { appId, installationId }: LarkAppCredential) {
  const app = deps.getApp(appId)
  const bot = app && app.installationId === installationId ? deps.getBot(app.botId) : null
  return app && bot ? { app, bot } : null
}

export function larkPublicAsk(
  bot: LarkRoutedMessage['bot'],
  app: LarkAppCredential,
  event: LarkRoutedMessage['event']
): boolean {
  return (
    event.appId === app.appId &&
    event.senderType === 'user' &&
    !event.writtenFor &&
    /^ou_\w+$/.test(event.senderOpenId) &&
    event.senderOpenId !== app.botOpenId &&
    (event.chatType === 'p2p' ||
      (event.chatType === 'group' &&
        Boolean(app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)))) &&
    bot.larkApps?.find((link) => link.appId === app.appId && link.region === app.region)
      ?.askPolicy === 'all'
  )
}

/** Null once the sender may no longer ask, or their app was disconnected. */
export function larkRoleNow(deps: Connections, routed: LarkRoutedMessage): SenderRole | null {
  const now = larkConnectionNow(deps, routed.app)
  if (!now || now.bot.paused || now.bot.id !== routed.bot.id) {
    return null
  }
  const { app, bot } = now
  const { senderOpenId, senderType, chatId } = routed.event
  // As at admission: another bot asks only by its own Who can ask entry.
  const person = senderType === 'user'
  const role = localSenderRole(
    bot,
    'lark',
    app.appId,
    person ? app.ownerOpenId : null,
    senderOpenId
  )
  const groupMayAsk =
    person &&
    routed.isGroup &&
    routed.mentionedBot &&
    localGroupAllowed(bot, 'lark', app.appId, chatId)
  return (
    role ??
    (groupMayAsk || (!routed.via && larkPublicAsk(bot, app, routed.event)) ? 'member' : null)
  )
}
