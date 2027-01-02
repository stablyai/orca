import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { botAutomationWhen } from '../../bots/automations/bot-automation-when'
import { hasAutomationSchedule } from '#shared/automation-event-triggers'
import { waitRunsAt } from '#shared/automation-once'
import type { Automation } from '#shared/automations/automation-definition'
import { formatAutomationNextRun } from '../automation-page-parts'
import { formatUiAutomationSchedule, withOtherTimeZone } from './automation-schedule-label'
import { shownNextRunAt } from '#shared/automations/scheduling/automation-schedule-spread'

type AutomationNextRunDisplay = {
  label: string
  /** The saved occurrence behind the label, still shown once it is due. */
  scheduledAt: number | null
}

/** How often a local automation runs, in the list and on its detail page. */
export function automationCadenceLabel(
  automation: Automation,
  t: Translate = translate,
  intlLocale?: string
): string {
  // A wait stores a schedule no Orca reaches: it reads "Once", then any events it waits for.
  if (automation.once && !hasAutomationSchedule(automation)) {
    return [t('automations.once', 'Once'), botAutomationWhen(automation)]
      .filter(Boolean)
      .join(' · ')
  }
  return automation.bot
    ? botAutomationWhen(automation)
    : withOtherTimeZone(
        formatUiAutomationSchedule(automation.rrule, t, intlLocale),
        automation.timezoneExplicit ? automation.timezone : undefined
      )
}

/** Why an automation that is on won't run: its bot is paused. */
export function automationBotPausedLabel(bot: string, t: Translate = translate): string {
  return t('automations.botPaused', '{{bot}} is paused', { bot })
}

/** What "Next run" says for a local automation, in the list and on its detail page. */
export function automationNextRunDisplay(
  automation: Automation,
  now: number,
  t: Translate = translate,
  intlLocale?: string,
  /** The name of the paused bot stopping it. */
  pausedBot?: string
): AutomationNextRunDisplay {
  if (!automation.enabled) {
    return {
      label: t('auto.components.automations.enablement.paused', 'Paused'),
      scheduledAt: null
    }
  }
  if (pausedBot) {
    return { label: automationBotPausedLabel(pausedBot, t), scheduledAt: null }
  }
  // Without a reachable schedule only a wait has a next run: when its host runs it.
  const dueAt = hasAutomationSchedule(automation) ? automation.nextRunAt : waitRunsAt(automation)
  if (dueAt === undefined) {
    return { label: t('automations.botEvents.nextRun', 'Runs on events'), scheduledAt: null }
  }
  return {
    label: formatAutomationNextRun(shownNextRunAt(dueAt, now), now, t, intlLocale),
    scheduledAt: dueAt || null
  }
}
