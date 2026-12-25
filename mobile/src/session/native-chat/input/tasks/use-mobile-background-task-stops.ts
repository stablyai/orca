import { useRef, useState } from 'react'
import { triggerSelection } from '../../../../platform/haptics/haptics'
import {
  structuredSessionConfirmedStopsStillListed,
  structuredSessionListedTaskRun
} from '../../../../../../src/shared/agent-session/view/structured-session-background-tasks-view'
import type { MobileStructuredBackgroundTasks } from './use-mobile-structured-background-tasks'

export type MobileBackgroundTaskStopping = { taskIds: ReadonlySet<string>; all: boolean }

const NO_TASKS: ReadonlySet<string> = new Set()
const NO_CONFIRMED_STOPS: ReadonlyMap<string, string> = new Map()
type ConfirmedBySession = ReadonlyMap<string, ReadonlyMap<string, string>>
const NO_CONFIRMED_SESSIONS: ConfirmedBySession = new Map()
type StoppingBySession = ReadonlyMap<string, MobileBackgroundTaskStopping>
const NO_SESSIONS: StoppingBySession = new Map()
const NOT_STOPPING: MobileBackgroundTaskStopping = { taskIds: NO_TASKS, all: false }

// Drop empty entries so the map does not grow over a long run.
function withEntry<T>(
  map: ReadonlyMap<string, T>,
  key: string,
  value: T | undefined
): ReadonlyMap<string, T> {
  const next = new Map(map)
  if (value) {
    next.set(key, value)
  } else {
    next.delete(key)
  }
  return next
}

export function useMobileBackgroundTaskStops(
  tasks: Pick<MobileStructuredBackgroundTasks, 'sessionKey' | 'view' | 'stop'>
): { stopping: MobileBackgroundTaskStopping; onStop: (taskId?: string) => void } {
  const { sessionKey, view, stop } = tasks
  // Per-session so one session's pending stops never show in or block another.
  const [stoppingBySession, setStoppingBySession] = useState<StoppingBySession>(NO_SESSIONS)
  const stoppingRef = useRef(NO_SESSIONS)
  const stopping = stoppingBySession.get(sessionKey) ?? NOT_STOPPING
  // Hold confirmed Stop per run until its row leaves; the provider may reuse task ids.
  const [confirmedBySession, setConfirmedBySession] =
    useState<ConfirmedBySession>(NO_CONFIRMED_SESSIONS)
  const confirmed = confirmedBySession.get(sessionKey) ?? NO_CONFIRMED_STOPS
  const confirmedListed = structuredSessionConfirmedStopsStillListed(view, confirmed)
  if (confirmedListed !== confirmed) {
    // A row that left and came back is a task the Stop did not end, so it offers Stop again.
    setConfirmedBySession(
      withEntry(confirmedBySession, sessionKey, confirmedListed.size ? confirmedListed : undefined)
    )
  }

  const updateStopping = (key: string, next: MobileBackgroundTaskStopping): void => {
    const settled = !next.all && next.taskIds.size === 0
    stoppingRef.current = withEntry(stoppingRef.current, key, settled ? undefined : next)
    setStoppingBySession(stoppingRef.current)
  }
  // Close same-frame double taps with a ref before React disables the button.
  const onStop = (taskId?: string): void => {
    const current = stoppingRef.current.get(sessionKey) ?? NOT_STOPPING
    // A pending Stop-all already covers every task.
    if (current.all || (taskId !== undefined && current.taskIds.has(taskId))) {
      return
    }
    triggerSelection()
    // A provider may reuse the row's id for the task's next run, which this Stop did not end.
    const run = taskId ? structuredSessionListedTaskRun(view, taskId) : null
    updateStopping(sessionKey, {
      taskIds: taskId ? new Set([...current.taskIds, taskId]) : current.taskIds,
      all: taskId ? current.all : true
    })
    void stop(taskId)
      .then((result) => {
        if (taskId && run !== null && result.status === 'accepted' && result.value.cancelled) {
          setConfirmedBySession((held) =>
            withEntry(held, sessionKey, new Map([...(held.get(sessionKey) ?? []), [taskId, run]]))
          )
        }
      })
      .finally(() => {
        const latest = stoppingRef.current.get(sessionKey) ?? NOT_STOPPING
        const taskIds = new Set(latest.taskIds)
        if (taskId) {
          taskIds.delete(taskId)
        }
        updateStopping(sessionKey, { taskIds, all: taskId ? latest.all : false })
      })
  }

  return {
    stopping: confirmedListed.size
      ? { ...stopping, taskIds: new Set([...stopping.taskIds, ...confirmedListed.keys()]) }
      : stopping,
    onStop
  }
}
