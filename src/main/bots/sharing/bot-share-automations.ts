// A bot's own repeating automations, as a package's schedules and event suggestions.
import { isConnectorTrigger } from '../../../shared/automation-event-triggers'
import { isGoogleTrigger } from '../../../shared/automation-google-triggers'
import { isFleetTrigger } from '../../../shared/automation-fleet-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Bot } from '../../../shared/bot-types'
import { botPackageResults } from '../../../shared/bots/sharing/bot-package'
import type { BotShareable } from './bot-share-sources'

export function readAutomations(
  bot: Bot,
  automations: readonly Automation[],
  leftOut: BotShareable['leftOut']
): Pick<BotShareable, 'schedules' | 'eventSuggestions'> {
  const own = automations.filter(
    (automation) => automation.bot?.botId === bot.id && !automation.once
  )
  const schedules: BotShareable['schedules'] = []
  const eventSuggestions: BotShareable['eventSuggestions'] = []
  for (const automation of own) {
    const results = botPackageResults(automation.bot?.resultsTo ?? 'chat')
    if (!automation.on?.length) {
      schedules.push({
        automationId: automation.id,
        id: `s${schedules.length + 1}`,
        name: automation.name,
        prompt: automation.prompt,
        rrule: automation.rrule,
        ...(automation.timezoneExplicit ? { timezone: automation.timezone } : {}),
        results: results === 'thread' ? 'chat' : results
      })
      continue
    }
    for (const trigger of automation.on) {
      // A fleet event names the owner's own hosts and pools, which a receiver doesn't have.
      if (isFleetTrigger(trigger)) {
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
  return { schedules, eventSuggestions }
}
