// Whether a waiting Feishu/Lark message may still start: its connection and its sender's role as they are now.
import { effectiveLarkGroupSettings } from '#shared/bot-types'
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

function larkGroupRule(bot: LarkRoutedMessage['bot'], appId: string, chatId: string) {
  return effectiveLarkGroupSettings(
    bot.larkApps?.find((app) => app.appId === appId),
    chatId
  )
}

/** Null once the sender may no longer ask, or their app was disconnected. */
export function larkRoleNow(
  deps: Connections,
  routed: Pick<
    LarkRoutedMessage,
    'app' | 'bot' | 'event' | 'isGroup' | 'mentionedBot' | 'quotedBot' | 'withoutMention'
  >
): SenderRole | null {
  const now = larkConnectionNow(deps, routed.app)
  if (!now || now.bot.id !== routed.bot.id) {
    return null
  }
  const { app, bot } = now
  const { senderOpenId, senderType, chatId } = routed.event
  if (routed.withoutMention && (bot.paused || !larkGroupRule(bot, app.appId, chatId).allText)) {
    return null
  }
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
    (routed.mentionedBot || routed.quotedBot) &&
    localGroupAllowed(bot, 'lark', app.appId, chatId)
  return role ?? (groupMayAsk ? 'member' : null)
}
