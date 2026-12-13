// What a schedule's runs and rules say in words: each fire's outcome with the server's reason for a
// skip, and why the preview refused a rule. Unknown values (a newer server) fall back to neutral copy.
import type { Translate } from '@/i18n/use-translate'
import type { ScheduleFireView } from '../../../../shared/cloud-bots/cloud-bots-schedule-wire'

function detailString(fire: ScheduleFireView, key: string): string | null {
  const value = fire.detail?.[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** One line per fire: started, or which rule kept it from starting. */
export function scheduleFireOutcomeCopy(fire: ScheduleFireView, t: Translate): string {
  switch (fire.outcome) {
    case 'accepted':
      return fire.detail?.joinedOpenRun === true
        ? t('cloudBots.schedules.fire.joined', 'Joined the run already open')
        : t('cloudBots.schedules.fire.started', 'Started a run')
    case 'skipped_overlap':
      return t(
        'cloudBots.schedules.fire.overlap',
        'Skipped: the last run from this schedule was still open'
      )
    case 'skipped_capacity':
      return t(
        'cloudBots.schedules.fire.capacity',
        'Skipped: Orca Cloud had no room for bot work then'
      )
    case 'refused': {
      const refusal = detailString(fire, 'refusal')
      return refusal === 'bot_not_enabled'
        ? t('cloudBots.schedules.fire.botOff', 'Not run: the bot was off or paused')
        : refusal
          ? t('cloudBots.schedules.fire.refusedWhy', 'Not run: {{reason}}', {
              reason: refusal.replaceAll('_', ' ')
            })
          : t('cloudBots.schedules.fire.refused', 'Not run')
    }
    case 'missed':
      return t(
        'cloudBots.schedules.fire.missed',
        'Missed: Orca Cloud was too late for this time to count'
      )
    case 'unknown':
      return t('cloudBots.schedules.fire.other', 'Handled')
  }
}

export function scheduleFireSkipped(fire: ScheduleFireView): boolean {
  return fire.outcome !== 'accepted'
}

/** The preview's refusal of a rule, as the editor says it. */
export function schedulePreviewReasonCopy(
  reason: string | undefined,
  minIntervalMinutes: number,
  t: Translate
): string {
  if (reason === 'too_frequent') {
    return t('cloudBots.schedules.tooFrequent', 'Runs can be at most every {{minutes}} minutes.', {
      minutes: minIntervalMinutes
    })
  }
  if (reason === 'invalid_timezone') {
    return t('cloudBots.schedules.badZone', 'That time zone isn’t one Orca Cloud knows.')
  }
  return t(
    'cloudBots.schedules.badCron',
    'That isn’t a five-field cron rule (minute hour day month weekday).'
  )
}
