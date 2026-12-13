// A cloud bot schedule as the editor holds it: the automations' cadence presets (hourly, daily,
// weekdays, weekly) or a custom five-field cron, read on the schedule's IANA zone. The server owns
// the rule's meaning (its 15-minute floor, DST, the next runs); this only builds and reads the text.
import type { AutomationSchedulePreset } from '../../../../shared/automations/automation-definition'
import { buildAutomationCronSchedule } from '../../../../shared/automations/scheduling/automation-schedule-occurrences'
import { classifyAutomationCronSchedule } from '../../../../shared/automations/scheduling/automation-schedules'
import type { ScheduleView } from '../../../../shared/cloud-bots/cloud-bots-schedule-wire'
import {
  formatAutomationTimeInput,
  parseAutomationTime
} from '../automations/authoring/AutomationTimeField'

export type CloudBotScheduleDraft = {
  name: string
  prompt: string
  preset: AutomationSchedulePreset
  /** HH:MM on the schedule's zone; only the minute counts for hourly. */
  time: string
  /** '0' (Sunday) to '6'. */
  dayOfWeek: string
  customCron: string
  timezone: string
  conversationMode: 'new' | 'single'
}

/** This computer's zone, the default for a new schedule (a person reads times on their own clock). */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

export function emptyScheduleDraft(timezone: string = localTimeZone()): CloudBotScheduleDraft {
  return {
    name: '',
    prompt: '',
    preset: 'weekly',
    time: '09:00',
    dayOfWeek: '1',
    customCron: '',
    timezone,
    conversationMode: 'new'
  }
}

/** A saved schedule back into the editor: a rule a preset names opens on that preset. */
export function draftOfSchedule(schedule: ScheduleView): CloudBotScheduleDraft {
  const base: CloudBotScheduleDraft = {
    ...emptyScheduleDraft(schedule.timezone),
    name: schedule.name,
    prompt: schedule.prompt,
    customCron: schedule.cron,
    conversationMode: schedule.conversationMode === 'single' ? 'single' : 'new'
  }
  const shape = classifyAutomationCronSchedule(schedule.cron)
  switch (shape.kind) {
    case 'hourly':
      return { ...base, preset: 'hourly', time: formatAutomationTimeInput(9, shape.minute) }
    case 'daily':
    case 'weekdays':
      return {
        ...base,
        preset: shape.kind,
        time: formatAutomationTimeInput(shape.hour, shape.minute)
      }
    case 'weekly':
      return {
        ...base,
        preset: 'weekly',
        time: formatAutomationTimeInput(shape.hour, shape.minute),
        dayOfWeek: String(shape.dayOfWeek)
      }
    case 'custom':
    case 'invalid':
      return { ...base, preset: 'custom' }
  }
}

export function cronOfDraft(draft: CloudBotScheduleDraft): string {
  if (draft.preset === 'custom') {
    return draft.customCron.trim()
  }
  const { hour, minute } = parseAutomationTime(draft.time)
  return buildAutomationCronSchedule({
    preset: draft.preset,
    hour,
    minute,
    dayOfWeek: Number(draft.dayOfWeek)
  })
}

/** Ready to send: the server still validates the rule, zone and floor and says why not. */
export function scheduleDraftComplete(draft: CloudBotScheduleDraft): boolean {
  const cron = cronOfDraft(draft)
  return (
    draft.name.trim().length > 0 &&
    draft.prompt.trim().length > 0 &&
    cron.length >= 9 &&
    draft.timezone.length > 0
  )
}

/** Only what changed, for a PATCH against the schedule's etag. */
export function scheduleDraftChanges(
  saved: ScheduleView,
  draft: CloudBotScheduleDraft
): Partial<Pick<ScheduleView, 'name' | 'prompt' | 'cron' | 'timezone'>> & {
  conversationMode?: 'new' | 'single'
} {
  const cron = cronOfDraft(draft)
  return {
    ...(draft.name.trim() !== saved.name ? { name: draft.name.trim() } : {}),
    ...(draft.prompt.trim() !== saved.prompt ? { prompt: draft.prompt.trim() } : {}),
    ...(cron !== saved.cron ? { cron } : {}),
    ...(draft.timezone !== saved.timezone ? { timezone: draft.timezone } : {}),
    ...(draft.conversationMode !== saved.conversationMode
      ? { conversationMode: draft.conversationMode }
      : {})
  }
}

/**
 * A run time on a wall clock: this computer's zone unless one is named. Intl applies each instant's
 * own offset, so a preview that crosses a DST change reads 9:00 on both sides when the rule says 9:00.
 */
export function formatScheduleTime(at: number, locale: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {})
  }).format(new Date(at))
}

/** The zone's short name at that instant (EST vs EDT), so a reader sees which side of DST a run is on. */
export function zoneAbbreviation(at: number, locale: string, timeZone: string): string {
  const part = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'short' })
    .formatToParts(new Date(at))
    .find((entry) => entry.type === 'timeZoneName')
  return part?.value ?? timeZone
}
