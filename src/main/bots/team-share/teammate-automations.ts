// Which automations a teammate's app lists, opens and changes: the ones they made themselves. It is
// what they find as their own, not a secret: whoever uses a bot can ask it about the others.
import type { Automation, AutomationBotTarget } from '#shared/automations/automation-definition'
import type { AutomationListResult } from '#shared/automations/ownership/automation-list-scope'
import type { BotRequestPerson } from '#shared/bots/access/bot-acts-for'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { teammateOf } from '../turns/bot-turn-audience'
import { actingShareScopeOf } from './teammate-view-caller'

/** Whether an automation was made for this person, by their login or their Orca account. */
export function isTheirs({ home, isFor }: AutomationBotTarget, person: BotRequestPerson): boolean {
  const idsOf = (one: BotRequestPerson) => [
    `${one.source}:${one.workspaceId}:${one.userId}`,
    teammateOf(one)?.accountId
  ]
  const theirs = isFor?.kind === 'person' ? idsOf(isFor) : [home]
  return idsOf(person).some((id) => id !== undefined && theirs.includes(id))
}

const isOfAccount = (target: AutomationBotTarget, accountId: string): boolean =>
  isTheirs(target, {
    kind: 'person',
    source: 'orca',
    userId: accountId,
    workspaceId: null,
    role: 'member'
  })

/** The one rule for the Automations page, the Home tab and an automation's line in a chat. */
export function teammateFindsAutomation(
  scope: BotShareCallerScope,
  { bot }: Pick<Automation, 'bot'>
): boolean {
  const { accountId } = actingShareScopeOf(scope) ?? scope
  return bot?.botId === scope.botId && isOfAccount(bot, accountId)
}

/** The Home tab's: on a view of someone's workspace, that person's which its viewer finds too. */
export function teammateHomeListsAutomation(
  scope: BotShareCallerScope,
  automation: Pick<Automation, 'bot'>
): boolean {
  return (
    !scope.viewsOwnerList &&
    teammateFindsAutomation(scope, automation) &&
    isOfAccount(automation.bot!, scope.accountId)
  )
}

export function teammateAutomationList(
  scope: BotShareCallerScope,
  listed: AutomationListResult
): AutomationListResult {
  const automations = listed.automations.filter((entry) => teammateFindsAutomation(scope, entry))
  const ids = new Set(automations.map(({ id }) => id))
  const items = listed.items.filter(({ automationId }) => ids.has(automationId))
  return {
    automations,
    items,
    ...(listed.orphanCount === undefined
      ? {}
      : { orphanCount: items.filter(({ selector }) => selector.kind === 'orphan').length })
  }
}
