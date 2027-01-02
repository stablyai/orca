// Whether a waiting Feishu/Lark message may still start: its connection and its sender's role as they are now.
import type { InboundMessage } from '../local-connectors/admission'
import {
  localGroupAllowed,
  localSenderRole,
  type SenderRole
} from '../local-connectors/sender-role'
import { matchesBotLarkGroupRegex } from '#shared/lark/lark-group-regex-rules'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkRoutedMessage, LarkRouterDeps } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'

type Connections = Pick<LarkRouterDeps, 'getApp' | 'getBot'>

/** Null once the app was disconnected, even if it was connected anew since. */
export function larkConnectionNow(deps: Connections, { appId, installationId }: LarkAppCredential) {
  const app = deps.getApp(appId)
  const bot = app && app.installationId === installationId ? deps.getBot(app.botId) : null
  return app && bot ? { app, bot } : null
}

/** Null once the sender may no longer ask, or their app was disconnected. */
export function larkRoleNow(
  deps: Connections,
  routed: Pick<
    LarkRoutedMessage,
    'app' | 'bot' | 'event' | 'isGroup' | 'mentionedBot' | 'quotedBot'
  >
): SenderRole | null {
  const now = larkConnectionNow(deps, routed.app)
  if (!now || now.bot.id !== routed.bot.id) {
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
    (routed.mentionedBot || routed.quotedBot) &&
    localGroupAllowed(bot, 'lark', app.appId, chatId)
  return role ?? (groupMayAsk ? 'member' : null)
}

/** Re-checks sender role for an unmentioned regex-triggered wake, enforcing live regex eligibility. */
export function larkRegexRoleNow(deps: Connections, routed: LarkRoutedMessage): SenderRole | null {
  const now = larkConnectionNow(deps, routed.app)
  if (!now || now.bot.id !== routed.bot.id) {
    return null
  }
  const { app, bot } = now
  const { senderOpenId, senderType, chatId } = routed.event
  if (
    senderType !== 'user' ||
    bot.paused ||
    !matchesBotLarkGroupRegex(bot, app.appId, chatId, routed.text)
  ) {
    return null
  }
  const role = localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, senderOpenId)
  return (
    role ?? (routed.isGroup && localGroupAllowed(bot, 'lark', app.appId, chatId) ? 'member' : null)
  )
}

/** True iff the app is still bound to the installation/bot and, for unmentioned regex wakes, still eligible. */
export function larkStillBound(
  deps: Connections,
  resolved: {
    app: LarkAppCredential
    bot: { id: string }
    inbound?: Pick<InboundMessage, 'place' | 'author' | 'text' | 'mentioned' | 'regexTriggered'>
  }
): boolean {
  const { app, bot: admittedBot, inbound } = resolved
  const now = larkConnectionNow(deps, app)
  if (!now || now.bot.id !== admittedBot.id) {
    return false
  }
  if (!inbound?.regexTriggered || inbound.mentioned) {
    return true
  }
  const { app: liveApp, bot } = now
  if (
    bot.paused ||
    !matchesBotLarkGroupRegex(bot, liveApp.appId, inbound.place.chatId, inbound.text ?? '')
  ) {
    return false
  }
  return (
    localSenderRole(bot, 'lark', liveApp.appId, liveApp.ownerOpenId, inbound.author.id) !== null ||
    localGroupAllowed(bot, 'lark', liveApp.appId, inbound.place.chatId)
  )
}

/** Returns the REST client only while `app`'s installation is still the active binding for `appId`. */
export function larkClientForInstallation<T>(
  deps: {
    getClient: (appId: string) => T | null
    getInstallationId?: (appId: string) => string | undefined
  },
  app: Pick<LarkAppCredential, 'appId' | 'installationId'>
): T | null {
  if (deps.getInstallationId && deps.getInstallationId(app.appId) !== app.installationId) {
    return null
  }
  return deps.getClient(app.appId)
}

/** Returns the live REST client for `routed`'s installation (surviving client refreshes, blocking rebinds/revoked regex rules). */
export function larkLiveDispatchClient<T>(
  deps: {
    getClient: (appId: string) => T | null
    getInstallationId?: (appId: string) => string | undefined
  },
  router: { roleNow?: (routed: LarkRoutedMessage) => SenderRole | null } | undefined,
  routed: LarkRoutedMessage
): T | null {
  const client = larkClientForInstallation(deps, routed.app)
  if (!client) {
    return null
  }
  if (routed.regexTriggered && !routed.mentionedBot && router?.roleNow?.(routed) === null) {
    return null
  }
  return client
}

/** Guards `upsertThread` against stale installations completing an in-flight open after rebind. */
export function larkGuardedStateStore(
  stateStore: LarkStateStore,
  isCurrent: () => boolean
): LarkStateStore {
  return new Proxy(stateStore, {
    get(target, prop, receiver) {
      if (prop === 'upsertThread') {
        return (...args: Parameters<LarkStateStore['upsertThread']>) => {
          if (isCurrent()) {
            return target.upsertThread(...args)
          }
          return undefined
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

/** Guards `replyInThreadDisabled.add` against stale installations completing an in-flight fallback after rebind. */
export function larkGuardedDisabledChats(
  disabledChats: Set<string>,
  isCurrent: () => boolean
): Set<string> {
  return new Proxy(disabledChats, {
    get(target, prop, receiver) {
      if (prop === 'add') {
        return (key: string) => {
          if (isCurrent()) {
            target.add(key)
          }
          return receiver
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}
