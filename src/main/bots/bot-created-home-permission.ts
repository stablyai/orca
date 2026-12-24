import { botHome, type BotHomeOf } from '../../shared/bots/bot-home-of'
import {
  newChatPermissionMode,
  newChatPermissionModeForSettings,
  isAgentChatPermissionChoice
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  withBotHomePermissionSync,
  setChatMode,
  saveFollowed,
  type HomePermissionRuntime
} from './bot-home-permission-sync'

/** The at-rest replacement started at Ask. Only now that it is a named Home can the owner's
 * serialized permission sync see it; read the current pin inside that same queue. */
export function syncCreatedBotHomePermission(
  runtime: HomePermissionRuntime,
  botId: string,
  of: BotHomeOf,
  sessionId: string
): Promise<void> {
  return withBotHomePermissionSync(botId, async () => {
    const host = await (await import('./bot-structured-host')).requireStructuredHost(runtime)
    const readTarget = () => {
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
      const record = host.deps.store.getRecord(sessionId)
      if (!bot || botHome(bot, of) !== sessionId || !record) {
        throw new Error('bot_home_permission_changed')
      }
      const mode = bot.permissionMode
        ? newChatPermissionMode(record.provider, bot.permissionMode)
        : newChatPermissionModeForSettings(record.provider, runtime.requireStore().getSettings())
      if (!mode) {
        throw new Error('bot_home_permission_changed')
      }
      return { bot, record, mode }
    }
    let target = readTarget()
    for (let attempt = 0; attempt < 3; attempt++) {
      const { bot, record, mode } = target
      if (record.permissionMode !== mode) {
        await setChatMode(host, bot, sessionId, record, mode)
      }
      // An owner can persist another pick while the fenced chat write runs. The next normal sync
      // is queued behind us; apply the newer target before admitting Home work, too.
      target = readTarget()
      if (target.mode !== mode || target.record.provider !== record.provider) {
        continue
      }
      // A refused grant must leave this replacement on Ask, never an unverified wider mode.
      const actual = target.record.permissionMode
      if (actual !== mode && actual !== 'ask') {
        throw new Error('bot_home_permission_changed')
      }
      if (!target.bot.permissionMode && isAgentChatPermissionChoice(actual)) {
        await saveFollowed(runtime, new Map([[botId, { entries: { [sessionId]: actual } }]]))
      }
      return
    }
    // Settings kept moving. Do not hold the permission queue forever or hand over work with a
    // stale grant: return the already-registered Home to Ask and report the failed reconciliation.
    if (target.record.permissionMode !== 'ask') {
      await setChatMode(host, target.bot, sessionId, target.record, 'ask')
    }
    if (host.deps.store.getRecord(sessionId)?.permissionMode !== 'ask') {
      throw new Error('bot_home_permission_refused')
    }
    throw new Error('bot_home_permission_changed')
  })
}
