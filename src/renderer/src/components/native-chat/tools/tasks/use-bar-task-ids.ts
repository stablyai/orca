import { useMemo } from 'react'
import type { StructuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'

/** The running tasks the bar above the message box lists. Kept while the ids are the same: a new
 *  set rebuilds the transcript's rows, and the roster changes with every progress report. */
export function useBarTaskIds(view: StructuredSessionBackgroundTasksView): ReadonlySet<string> {
  const key = view.show ? JSON.stringify(view.tasks.map(({ id }) => id)) : '[]'
  return useMemo(() => new Set<string>(JSON.parse(key)), [key])
}
