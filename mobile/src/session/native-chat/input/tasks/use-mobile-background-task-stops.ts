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
type StoppingBySession = ReadonlyMap<string, MobileBackgroundTaskStopping>
const NO_SESSIONS: StoppingBySession = new Map()
const NOT_STOPPING: MobileBackgroundTaskStopping = { taskIds: NO_TASKS, all: false }

export function useMobileBackgroundTaskStops(
  tasks: Pick<MobileStructuredBackgroundTasks, 'sessionKey' | 'view' | 'stop'>
): { stopping: MobileBackgroundTaskStopping; onStop: (taskId?: string) => void } {
  const { sessionKey, view, stop } = tasks
  // Per-session so one session's pending stops never show in or block another.
  const [stoppingBySession, setStoppingBySession] = useState<StoppingBySession>(NO_SESSIONS)
  const stoppingRef = useRef(NO_SESSIONS)
  const stopping = stoppingBySession.get(sessionKey) ?? NOT_STOPPING
  // Hold confirmed Stop per run until its row leaves; the provider may reuse task ids.
  const [confirmed, setConfirmed] = useState<ReadonlyMap<string, string>>(NO_CONFIRMED_STOPS)
  const confirmedListed = structuredSessionConfirmedStopsStillListed(view, confirmed)
  if (confirmedListed !== confirmed) {
    // A row that left and came back is a task the Stop did not end, so it offers Stop again.
    setConfirmed(confirmedListed)
  }

  const updateStopping = (key: string, next: MobileBackgroundTaskStopping): void => {
    stoppingRef.current = new Map(stoppingRef.current).set(key, next)
    setStoppingBySession(stoppingRef.current)
  }
  // Close same-frame double taps with a ref before React disables the button.
  const onStop = (taskId?: string): void => {
    const current = stoppingRef.current.get(sessionKey) ?? NOT_STOPPING
    if (taskId ? current.taskIds.has(taskId) : current.all) {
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
          setConfirmed((held) => new Map([...held, [taskId, run]]))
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
