import type { AutomationDraft } from './AutomationEditorDialog'

export type AutomationEditBaseline = { draftKey: string; hostKey: string | null }

export function automationDraftKey(draft: AutomationDraft): string {
  // Leaving Custom keeps its cron text, which no longer affects a non-custom schedule.
  return JSON.stringify({
    ...draft,
    ...(draft.preset === 'custom' ? {} : { customSchedule: '' }),
    eventsOnly: draft.eventsOnly === true
  })
}
