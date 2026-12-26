// Decode child views once at client admission so equality and readers never consume raw wire rows.

import type { AgentSessionBackgroundTaskState } from './agent-session-background-task-wire'
import { backgroundTaskStatesEqual } from './agent-session-background-task-state-equality'
import { decodeAgentChildWorkViews } from '../../agent-status/child-work/agent-status-child-work-view-wire'

/** Preserve identity on repeated rosters so memoized readers skip unchanged frames. */
export function admitAgentSessionBackgroundTaskState(
  next: AgentSessionBackgroundTaskState | null | undefined,
  previous?: AgentSessionBackgroundTaskState | null
): AgentSessionBackgroundTaskState | null | undefined {
  if (!next) {
    return next
  }
  // Command availability is credit, not roster state: only the desktop credit latch decodes it,
  // from the frame itself, so it is never kept or compared here (and phones never carry it).
  const { children: raw, finishedRuns: rawRuns, commandDetailsAvailable: _credit, ...rest } = next
  const children = decodeAgentChildWorkViews(raw)
  const finishedRuns = decodeAgentChildWorkViews(rawRuns)
  const decoded = {
    ...rest,
    ...(children ? { children } : {}),
    ...(finishedRuns ? { finishedRuns } : {})
  }
  return previous && backgroundTaskStatesEqual(decoded, previous) ? previous : decoded
}
