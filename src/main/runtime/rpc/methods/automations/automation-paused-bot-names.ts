import type { Automation } from '#shared/automations/automation-definition'
import { automationPausedBot } from '#shared/automations/automation-paused-bot'
import type { RpcContext } from '../../core'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'

/** Names only for rows on this host. The CLI needs no separate bots.list request. */
export function pausedBotNames(context: RpcContext, rows: readonly Automation[]) {
  if (!isAgentRpcCaller(context.caller) || !rows.some((row) => row.enabled && row.bot)) {
    return {}
  }
  const bots = new Map(context.runtime.parts.bots.records.list().map((bot) => [bot.id, bot]))
  const entries = rows.flatMap((row) => {
    const bot = row.bot && bots.get(row.bot.botId)
    const paused = automationPausedBot(row, bot ? [bot] : [])
    return paused ? [[row.id, paused.name] as const] : []
  })
  return entries.length ? { pausedBotNames: Object.fromEntries(entries) } : {}
}
