// Which automations a teammate's app lists, opens and changes: the ones they made themselves. It is
// what they find as their own, not a secret: whoever uses a bot can ask it about the others.
import { asksForNewWebhook } from '#shared/automation-event-triggers'
import type { Automation, AutomationBotTarget } from '#shared/automations/automation-definition'
import type { AutomationListResult } from '#shared/automations/ownership/automation-list-scope'
import type { BotRequestPerson } from '#shared/bots/access/bot-acts-for'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { teammateOf } from '../turns/bot-turn-audience'
import { actingShareScopeOf } from './teammate-view-caller'

/** Whether an automation was made for this person, by their login or their Orca account; `onTeam` as in
 *  `teammateOf`. */
export function isTheirs(
  { home, isFor }: AutomationBotTarget,
  person: BotRequestPerson,
  onTeam: boolean
): boolean {
  const idsOf = (one: BotRequestPerson) => [
    `${one.source}:${one.workspaceId}:${one.userId}`,
    teammateOf(one, onTeam)?.accountId
  ]
  const theirs = isFor?.kind === 'person' ? idsOf(isFor) : [home]
  return idsOf(person).some((id) => id !== undefined && theirs.includes(id))
}

/** `isTheirs`, by their Orca account: the app and a chat's commands ask the same. */
export const isOfAccount = (
  target: AutomationBotTarget,
  accountId: string,
  onTeam: boolean
): boolean =>
  isTheirs(
    target,
    { kind: 'person', source: 'orca', userId: accountId, workspaceId: null, role: 'member' },
    onTeam
  )

export type SavedAutomationFields = Partial<Pick<Automation, 'on' | 'precheck'>>

/** What no Member's automation gets, from their app or by a chat's command: a check command, which
 *  would not run (`botPrecheckRefusal`), and a new webhook. */
export const savesWhatMembersMayNot = (
  write: SavedAutomationFields & { updates?: SavedAutomationFields }
): boolean =>
  [write, write.updates].some((made) => Boolean(made?.precheck) || asksForNewWebhook(made?.on))

/** The one rule for the Automations page, the Home tab and an automation's line in a chat. */
export function teammateFindsAutomation(
  scope: BotShareCallerScope,
  { bot }: Pick<Automation, 'bot'>,
  onTeam: boolean
): boolean {
  const { accountId } = actingShareScopeOf(scope) ?? scope
  return bot?.botId === scope.botId && isOfAccount(bot, accountId, onTeam)
}

/** The Home tab's: on a view of someone's workspace, that person's which its viewer finds too. */
export function teammateHomeListsAutomation(
  scope: BotShareCallerScope,
  automation: Pick<Automation, 'bot'>,
  onTeam: boolean
): boolean {
  return (
    !scope.viewsOwnerList &&
    teammateFindsAutomation(scope, automation, onTeam) &&
    isOfAccount(automation.bot!, scope.accountId, onTeam)
  )
}

export function teammateAutomationList(
  scope: BotShareCallerScope,
  listed: AutomationListResult,
  onTeam: boolean
): AutomationListResult {
  const automations = listed.automations.filter((entry) =>
    teammateFindsAutomation(scope, entry, onTeam)
  )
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
