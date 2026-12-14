import { isKnownTimeZone } from '../../../../../shared/automations/scheduling/automation-schedule-calendar'
import { activeAutomationPauseUntil } from '../../../../../shared/automations/scheduling/automation-timed-pause'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { botAutomationWhen } from '../../bots/bot-automation-when'
import { hasAutomationSchedule } from '../../../../../shared/automation-event-triggers'
import { waitRunsAt } from '../../../../../shared/automation-once'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { formatAutomationNextRun } from '../automation-page-parts'
import { formatUiAutomationSchedule } from './automation-schedule-label'
import { shownNextRunAt } from '../../../../../shared/automations/scheduling/automation-schedule-spread'

export type AutomationNextRunDisplay = {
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
    : formatUiAutomationSchedule(automation.rrule, t, intlLocale)
}

/** What "Next run" says for a local automation, in the list and on its detail page. */
export function automationNextRunDisplay(
  automation: Automation,
  now: number,
  t: Translate = translate,
  intlLocale?: string
): AutomationNextRunDisplay {
  const pauseUntil = activeAutomationPauseUntil(automation, now)
  if (pauseUntil !== undefined) {
    const date = uiDateTimeFormat(
      {
        timeZone: isKnownTimeZone(automation.timezone) ? automation.timezone : undefined,
        dateStyle: 'medium',
        timeStyle: 'short'
      },
      intlLocale
    ).format(pauseUntil)
    return {
      label: t('automations.timedPause.until', 'Paused until {{date}}', { date }),
      scheduledAt: pauseUntil
    }
  }
  if (!automation.enabled) {
    return {
      label: t('auto.components.automations.enablement.paused', 'Paused'),
      scheduledAt: null
    }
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

export function automationDetailStatus(
  automation: Automation,
  now: number,
  needsMigration: boolean,
  t: Translate,
  intlLocale: string
): { active: boolean; statusLabel: string; pauseLabel: string | null } {
  const pausedUntil = activeAutomationPauseUntil(automation, now)
  const active = automation.enabled && pausedUntil === undefined
  const statusLabel = !active
    ? t('auto.components.automations.enablement.paused', 'Paused')
    : needsMigration
      ? t('auto.components.automations.AutomationDetail.needsMigration', 'Needs migration')
      : t('auto.components.automations.AutomationDetail.active', 'Active')
  const pauseLabel =
    pausedUntil === undefined
      ? null
      : automationNextRunDisplay(automation, now, t, intlLocale).label
  return { active, statusLabel, pauseLabel }
}
