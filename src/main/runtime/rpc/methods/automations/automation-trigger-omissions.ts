import type { RuntimeAutomationCommands } from '../../../integrations/automations/runtime-automation-commands'
import type { RpcContext } from '../../core'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { isAgentRpcCaller, isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { cloudEventRules } from '../../../../../shared/bot-event-sources'
import { onceClaimed } from '../../../../../shared/automation-once'
import { isLocalChatTrigger } from '#shared/automation-event-triggers'
import { whyNotAsThem } from '../../../../bots/turns/bot-read-for'
import { getLocalChatActions } from '../../../../local-connectors/chat-actions'

/** Waits whose one run has started: each is deleted once that run finishes, not waiting meanwhile. */
export function firedWaits(
  runtime: {
    parts: { commands: { automations: Pick<RuntimeAutomationCommands, 'listRunsByAutomation'> } }
  },
  automations: readonly Automation[]
): string[] {
  const waits = automations.filter((automation) => automation.once)
  if (waits.length === 0) {
    return []
  }
  try {
    const runs = runtime.parts.commands.automations.listRunsByAutomation(waits.map(({ id }) => id))
    return waits.filter((wait) => onceClaimed(wait, runs.get(wait.id) ?? [])).map(({ id }) => id)
  } catch {
    // Unreadable run history must not fail the list; its waits read as before.
    return []
  }
}

/** For the CLI only: apps re-read lists often and show no omissions there. */
export async function triggerOmissions(
  context: RpcContext,
  rows: readonly Automation[],
  fired?: string[]
) {
  return isAgentRpcCaller(context.caller) ? omissionsOf(context, rows, fired) : {}
}

/** For one opened automation, which a person's window also shows. */
export async function shownTriggerOmissions(context: RpcContext, automation: Automation) {
  return isAgentRpcCaller(context.caller) || isPersonRpcCaller(context)
    ? omissionsOf(context, [automation])
    : {}
}

// Compute against the full host inventory, but only return rules in the caller's visible rows.
async function omissionsOf(context: RpcContext, rows: readonly Automation[], fired?: string[]) {
  const finished = new Set(fired ?? firedWaits(context.runtime, rows))
  const visible = rows.filter(
    (row) =>
      row.enabled &&
      row.bot &&
      row.on?.length &&
      cloudEventRules(row.on).length &&
      !finished.has(row.id)
  )
  if (visible.length === 0) {
    return {}
  }
  try {
    const omitted = await context.runtime.parts.bots.getConnectorCloud()?.omittedTriggers()
    if (!omitted?.length) {
      return {}
    }
    const byAutomation = Map.groupBy(omitted, (rule) => rule.automationId)
    const entries = visible.flatMap(({ id, on, bot }) => {
      const rules = byAutomation.get(id)
      if (!rules) {
        return []
      }
      const allowed = new Set(on?.map((rule) => rule.id))
      const ids = rules.flatMap((rule) =>
        rule.botId === bot?.botId && allowed.has(rule.id) ? [rule.id] : []
      )
      return ids.length ? [[id, ids] as const] : []
    })
    return entries.length
      ? ({ omittedTriggerIds: Object.fromEntries(entries) } satisfies AddedReplyField<
          RpcResultByMethod['automation.create'],
          'omittedTriggerIds'
        >)
      : {}
  } catch {
    // An unavailable connector must not turn a successful save into an error.
    return {}
  }
}

/** Why a just saved rule may never hear its messages, or its runs not read as whom they are for; what the chat app can't say stays unsaid. */
export async function hearingNotes(
  { runtime, caller }: RpcContext,
  { id, enabled, bot: target, on }: Automation
) {
  // Only the command line shows it, so no window or phone waits for the chat app.
  if (!isAgentRpcCaller(caller) || !enabled) {
    return {}
  }
  const bot = target && runtime.parts.bots.records.list().find((entry) => entry.id === target.botId)
  const notes = bot
    ? await Promise.all(
        (on ?? []).filter(isLocalChatTrigger).map(async ({ source, subject, in: places = [] }) => {
          const ask = getLocalChatActions(source)?.hearingNote
          return await ask?.(runtime, bot, subject ? [subject] : places).catch(() => null)
        })
      )
    : []
  const whom = target?.isFor
  // In a chat's own conversation its app may still know them.
  const passedOn =
    target?.runsIn === 'new' && whom?.kind === 'person' && whom.relayed ? [whyNotAsThem(whom)] : []
  const said = [...new Set([...passedOn, ...notes.flatMap((note) => note ?? [])])]
  return said.length
    ? ({ hearingNotes: { [id]: said.join('\n') } } satisfies AddedReplyField<
        RpcResultByMethod['automation.create'],
        'hearingNotes'
      >)
    : {}
}
