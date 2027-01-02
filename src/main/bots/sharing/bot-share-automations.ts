// A bot's own repeating automations, as a package's schedules and event suggestions.
import {
  hasAutomationSchedule,
  isConnectorTrigger,
  isLocalChatTrigger,
  type LocalChatEventSource
} from '#shared/automation-event-triggers'
import { isGoogleTrigger } from '#shared/automation-google-triggers'
import { isFleetTrigger } from '#shared/automation-fleet-triggers'
import type { Automation } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import { BOT_PACKAGE_SCHEDULES_MAX, botPackageResults } from '#shared/bots/sharing/bot-package'
import type { BotShareable } from './bot-share-sources'

// A copy's reader knows no Teams rules yet, nor this computer's own chat apps.
const isLeftOutOfCopies = <Rule extends { source: string }>(
  rule: Rule
): rule is Extract<Rule, { source: LocalChatEventSource | 'teams' }> =>
  isLocalChatTrigger(rule) || rule.source === 'teams'

export function readAutomations(
  bot: Bot,
  automations: readonly Automation[],
  leftOut: BotShareable['leftOut']
): Pick<BotShareable, 'schedules' | 'eventSuggestions'> {
  // One made for somebody else is theirs, not the sharer's to pass on. Those with no event come first, so
  // the limit drops the schedules whose event still goes out.
  const own = automations
    .filter(
      ({ bot: target, once }) => target?.botId === bot.id && !target.home && !target.isFor && !once
    )
    .sort((left, right) => Number(!!left.on?.length) - Number(!!right.on?.length))
  const schedules: BotShareable['schedules'] = []
  const eventSuggestions: BotShareable['eventSuggestions'] = []
  for (const automation of own) {
    const results = botPackageResults(automation.bot?.resultsTo ?? 'chat')
    if (hasAutomationSchedule(automation)) {
      schedules.push({
        automationId: automation.id,
        id: `s${schedules.length + 1}`,
        name: automation.name,
        prompt: automation.prompt,
        rrule: automation.rrule,
        ...(automation.timezoneExplicit ? { timezone: automation.timezone } : {}),
        results: results === 'thread' ? 'chat' : results
      })
    }
    const on = automation.on ?? []
    if (on.length > 0 && on.every(isLeftOutOfCopies)) {
      leftOut.push({ kind: 'automation', name: automation.name, why: 'event' })
    }
    for (const trigger of on) {
      // A fleet event names the owner's own hosts and pools, which a receiver doesn't have.
      if (isLeftOutOfCopies(trigger) || isFleetTrigger(trigger)) {
        continue
      }
      if (!isConnectorTrigger(trigger) && !isGoogleTrigger(trigger)) {
        leftOut.push({ kind: 'automation', name: automation.name, why: 'webhook' })
        continue
      }
      const textContains = 'textContains' in trigger ? trigger.textContains : undefined
      eventSuggestions.push({
        automationId: automation.id,
        id: `e${eventSuggestions.length + 1}`,
        name: automation.name,
        prompt: automation.prompt,
        source: trigger.source,
        event: trigger.event,
        ...(textContains ? { textContains } : {}),
        results
      })
    }
  }
  for (const { name } of schedules.splice(BOT_PACKAGE_SCHEDULES_MAX)) {
    leftOut.push({ kind: 'automation', name, why: 'schedule-limit' })
  }
  return { schedules, eventSuggestions }
}
