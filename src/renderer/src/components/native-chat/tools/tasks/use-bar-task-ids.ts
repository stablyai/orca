import { useMemo } from 'react'
import type { StructuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'
import { ACP_BACKGROUND_TASK_ID_PREFIX } from '#shared/native-chat/input/task-lists/native-chat-background-task-row'

const ACP_ID = new RegExp(`^${ACP_BACKGROUND_TASK_ID_PREFIX}`)

/** The running tasks the bar above the message box lists. Kept while the ids are the same: a new
 *  set rebuilds the transcript's rows, and the roster changes with every progress report. */
export function useBarTaskIds(view: StructuredSessionBackgroundTasksView): ReadonlySet<string> {
  // The bar's ids of these tasks carry a prefix that their rows' ids lack.
  const ids = view.tasks.map(({ id }) => id.replace(ACP_ID, ''))
  const key = view.show ? JSON.stringify(ids) : '[]'
  return useMemo(() => new Set<string>(JSON.parse(key)), [key])
}
