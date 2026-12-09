import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { hasAutomationSchedule } from '../../../../../shared/automation-event-triggers'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { formatAutomationNextRun } from '../automation-page-parts'
import { shownNextRunAt } from '../../../../../shared/automations/scheduling/automation-schedule-spread'

export type AutomationNextRunDisplay = {
  label: string
  /** The saved occurrence behind the label, still shown once it is due. */
  scheduledAt: number | null
}

/** What "Next run" says for a local automation, in the list and on its detail page. */
export function automationNextRunDisplay(
  automation: Automation,
  now: number,
  t: Translate = translate,
  intlLocale?: string
): AutomationNextRunDisplay {
  if (!automation.enabled) {
    return {
      label: t('auto.components.automations.enablement.paused', 'Paused'),
      scheduledAt: null
    }
  }
  // An events-only automation has no next run, only the schedule no Orca reaches.
  if (!hasAutomationSchedule(automation)) {
    return { label: t('automations.botEvents.nextRun', 'Runs on events'), scheduledAt: null }
  }
  return {
    label: formatAutomationNextRun(shownNextRunAt(automation.nextRunAt, now), now, t, intlLocale),
    scheduledAt: automation.nextRunAt || null
  }
}
