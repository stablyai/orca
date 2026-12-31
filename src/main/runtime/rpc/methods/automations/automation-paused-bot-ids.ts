import type { Automation } from '#shared/automations/automation-definition'
import { automationPausedBot } from '#shared/automations/automation-paused-bot'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcContext } from '../../core'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'

/** Saves the CLI a bots.list request; windows and phones already hold the bots. */
export function pausedBotAutomationIds(context: RpcContext, rows: readonly Automation[]) {
  if (!isAgentRpcCaller(context.caller) || !rows.some((row) => row.enabled && row.bot)) {
    return {}
  }
  const paused = context.runtime.parts.bots.records.list().filter((bot) => bot.paused)
  const ids = rows.filter((row) => automationPausedBot(row, paused)).map((row) => row.id)
  return ids.length > 0
    ? ({ pausedBotAutomationIds: ids } satisfies AddedReplyField<
        RpcResultByMethod['automation.show'],
        'pausedBotAutomationIds'
      >)
    : {}
}
