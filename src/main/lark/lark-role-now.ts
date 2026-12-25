// Whether a waiting Feishu/Lark message may still start: its connection and its sender's role as they are now.
import {
  localGroupAllowed,
  localSenderRole,
  type SenderRole
} from '../local-connectors/sender-role'
import { matchesBotLarkGroupRegex } from '../../shared/lark/lark-group-regex-rules'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkRoutedMessage, LarkRouterDeps } from './lark-router-types'

type Connections = Pick<LarkRouterDeps, 'getApp' | 'getBot'>

/** Null once the app was disconnected, even if it was connected anew since. */
export function larkConnectionNow(deps: Connections, { appId, installationId }: LarkAppCredential) {
  const app = deps.getApp(appId)
  const bot = app && app.installationId === installationId ? deps.getBot(app.botId) : null
  return app && bot ? { app, bot } : null
}

/** Null once the sender may no longer ask, or their app was disconnected. */
export function larkRoleNow(deps: Connections, routed: LarkRoutedMessage): SenderRole | null {
  const now = larkConnectionNow(deps, routed.app)
  if (!now || now.bot.id !== routed.bot.id) {
    return null
  }
  const { app, bot } = now
  const { senderOpenId, senderType, chatId } = routed.event
  // As at admission: another bot asks only by its own Who can ask entry.
  const person = senderType === 'user'
  if (
    routed.regexTriggered &&
    !routed.mentionedBot &&
    (!person || !matchesBotLarkGroupRegex(bot, app.appId, chatId, routed.text))
  ) {
    return null
  }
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
    (routed.mentionedBot || routed.regexTriggered) &&
    localGroupAllowed(bot, 'lark', app.appId, chatId)
  return role ?? (groupMayAsk ? 'member' : null)
}
