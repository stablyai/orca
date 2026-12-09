import { track } from '@/diagnostics/telemetry/telemetry'
import { utcDayIndex } from '../../../../../shared/telemetry/telemetry-day'
import type { EventProps } from '../../../../../shared/telemetry/telemetry-event-classification'

type CreateMoreAction = EventProps<'workspace_create_more'>['action']

const lastTrackedDay = new Map<CreateMoreAction, number>()

/** Once per action per UTC day: the question is how many people, not how often. */
export function trackCreateMore(action: CreateMoreAction): void {
  const day = utcDayIndex()
  if (lastTrackedDay.get(action) === day) {
    return
  }
  lastTrackedDay.set(action, day)
  track('workspace_create_more', { action })
}

/** One per card: a second workspace from it is a repeat; a Retry reuses its creationId. */
export function createRepeatCreateTracker(): (creationId: string) => void {
  const created = new Set<string>()
  return (creationId) => {
    if (created.add(creationId).size > 1) {
      trackCreateMore('repeat_created')
    }
  }
}
