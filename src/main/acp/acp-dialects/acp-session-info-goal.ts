// Agents report each /goal change as `<agent>/goal` metadata on `session_info_update`, null once cleared.

import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { AcpDialectNotification, AcpThreadGoalReport } from './acp-dialect'

/** Undefined for every other notification, so the update keeps its standard handling. */
export function sessionInfoGoalNotification(
  method: string,
  params: unknown,
  metaKey: string,
  report: (value: unknown) => AcpThreadGoalReport | undefined
): AcpDialectNotification | undefined {
  // Plain checks first: this runs on every streamed update, and most carry no goal.
  if (
    method !== 'session/update' ||
    !isRecord(params) ||
    !isRecord(params.update) ||
    params.update.sessionUpdate !== 'session_info_update'
  ) {
    return undefined
  }
  const meta = params.update._meta
  const threadGoal =
    isRecord(meta) && Object.hasOwn(meta, metaKey)
      ? meta[metaKey] === null
        ? { goal: null }
        : report(meta[metaKey])
      : undefined
  return threadGoal ? { disposition: 'map', threadGoal } : undefined
}
