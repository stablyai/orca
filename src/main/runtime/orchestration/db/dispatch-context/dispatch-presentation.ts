import type { DispatchContextRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { orchestrationProjectionFacts } from '../../crew/orchestration-projection-facts'

export { isRecentPresentationDispatch } from './presentation-completion-source'

export function listSessionDispatchesForPresentation(
  this: OrchestrationDb,
  now: number,
  sessions?: readonly string[]
): { dispatch: DispatchContextRow; order: number }[] {
  return (
    orchestrationProjectionFacts(this, now)?.view.listSessionDispatchesForPresentation(
      now,
      sessions
    ) ?? []
  )
}
