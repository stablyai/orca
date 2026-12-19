import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNativeChatViewGuard } from '../../pane/ownership/native-chat-view-memory'
import type { AgentSessionCancelResult } from '../../../../../../shared/agent-session/agent-session-wire'
import {
  structuredSessionConfirmedStopsStillListed,
  structuredSessionListedTaskRun,
  type StructuredSessionBackgroundTasksView
} from '../../../../../../shared/agent-session/view/structured-session-background-tasks-view'

type StoppingBackgroundTasks = {
  sessionId: string
  taskIds: ReadonlySet<string>
  dismissingTaskIds?: ReadonlySet<string>
  all: boolean
}

/** Each confirmed Stop's task, with the run it was pressed on. */
type ConfirmedStops = { sessionId: string; taskIds: ReadonlyMap<string, string> }

const NO_STOPPING_TASKS: ReadonlySet<string> = new Set()
const NO_CONFIRMED_STOPS: ReadonlyMap<string, string> = new Map()

/** The session's background-work Stop, shared by the agents strip and an open subagent's bar. */
export type StructuredSessionTaskStop = {
  stoppingTaskIds: ReadonlySet<string>
  /** Subset of `stoppingTaskIds` whose in-flight action is a local Dismiss rather than Stop. */
  dismissingTaskIds?: ReadonlySet<string>
  stoppingAll: boolean
  onStop: (taskId?: string) => void
  /** Settle a command the provider cannot report on; it is never sent a stop. */
  onDismiss?: (taskId: string, sessionId: string) => void
}

export function useStructuredSessionTaskStop(
  sessionId: string,
  tasks: {
    backgroundTasks: StructuredSessionBackgroundTasksView
    stopBackgroundTask: (taskId?: string) => Promise<AgentSessionCancelResult | null>
    dismissBackgroundTask?: (taskId: string) => Promise<AgentSessionCancelResult | null>
  }
): StructuredSessionTaskStop {
  // Kept with the chat tab: a view released mid-Stop returns with its Stop buttons still pending.
  const [stopping, setStopping] = useNativeChatViewGuard<StoppingBackgroundTasks | null>(
    'task-stop',
    null
  )
  // Keep confirmed Stop buttons pending until that specific run leaves the strip.
  const [confirmed, setConfirmed] = useState<ConfirmedStops | null>(null)
  const activeStopping = stopping?.sessionId === sessionId ? stopping : null
  const activeConfirmed = confirmed?.sessionId === sessionId ? confirmed.taskIds : null
  const confirmedListed = activeConfirmed
    ? structuredSessionConfirmedStopsStillListed(tasks.backgroundTasks, activeConfirmed)
    : null
  if (confirmedListed !== activeConfirmed) {
    // A row that left and came back is a task the Stop did not end, so it offers Stop again.
    setConfirmed(confirmedListed?.size ? { sessionId, taskIds: confirmedListed } : null)
  }
  const stoppingIds = activeStopping?.taskIds ?? NO_STOPPING_TASKS
  const dismissingTaskIds = activeStopping?.dismissingTaskIds ?? NO_STOPPING_TASKS
  const stoppingTaskIds = useMemo(
    () =>
      confirmedListed?.size ? new Set([...stoppingIds, ...confirmedListed.keys()]) : stoppingIds,
    [stoppingIds, confirmedListed]
  )

  // One Stop for the session's life: a session update rebuilds its controller, never the strip.
  const latest = useRef({ sessionId, tasks })
  useLayoutEffect(() => {
    latest.current = { sessionId, tasks }
  })
  const onStop = useCallback(
    (taskId?: string) => {
      const { sessionId, tasks } = latest.current
      // A provider may reuse the row's id for the task's next run, which this Stop did not end.
      const run = taskId ? structuredSessionListedTaskRun(tasks.backgroundTasks, taskId) : null
      setStopping((current) => {
        const same = current?.sessionId === sessionId
        const taskIds = new Set(same ? current.taskIds : NO_STOPPING_TASKS)
        const dismissing = new Set(
          same ? (current.dismissingTaskIds ?? NO_STOPPING_TASKS) : NO_STOPPING_TASKS
        )
        if (taskId) {
          taskIds.add(taskId)
          dismissing.delete(taskId)
        }
        return {
          sessionId,
          taskIds,
          dismissingTaskIds: dismissing,
          all: taskId ? same && current.all : true
        }
      })
      void tasks
        .stopBackgroundTask(taskId)
        .then((result) => {
          if (taskId && run !== null && result?.cancelled) {
            setConfirmed((current) => ({
              sessionId,
              taskIds: new Map([
                ...(current?.sessionId === sessionId ? current.taskIds : NO_CONFIRMED_STOPS),
                [taskId, run]
              ])
            }))
          }
        })
        .finally(() => {
          setStopping((current) => {
            if (current?.sessionId !== sessionId) {
              return current
            }
            const taskIds = new Set(current.taskIds)
            const dismissing = new Set(current.dismissingTaskIds ?? NO_STOPPING_TASKS)
            if (taskId) {
              taskIds.delete(taskId)
              dismissing.delete(taskId)
            }
            const all = taskId ? current.all : false
            return taskIds.size === 0 && !all
              ? null
              : { sessionId, taskIds, dismissingTaskIds: dismissing, all }
          })
        })
    },
    [setStopping]
  )

  const stoppingAll = activeStopping?.all ?? false
  const hasDismiss = Boolean(tasks.dismissBackgroundTask)
  const onDismiss = useCallback(
    (taskId: string, rowSessionId: string) => {
      const { sessionId, tasks } = latest.current
      // A held Dismiss can outlive a slot swap; never settle another chat's matching handle.
      if (rowSessionId !== sessionId) {
        return
      }
      const dismiss = tasks.dismissBackgroundTask
      if (!dismiss) {
        return
      }
      setStopping((current) => {
        const same = current?.sessionId === sessionId
        return {
          sessionId,
          taskIds: new Set([...(same ? current.taskIds : NO_STOPPING_TASKS), taskId]),
          dismissingTaskIds: new Set([
            ...(same ? (current.dismissingTaskIds ?? NO_STOPPING_TASKS) : NO_STOPPING_TASKS),
            taskId
          ]),
          all: same && current.all
        }
      })
      void dismiss(taskId)
        .catch(() => undefined)
        .finally(() => {
          setStopping((current) => {
            if (current?.sessionId !== sessionId) {
              return current
            }
            const taskIds = new Set(current.taskIds)
            const dismissing = new Set(current.dismissingTaskIds ?? NO_STOPPING_TASKS)
            taskIds.delete(taskId)
            dismissing.delete(taskId)
            return taskIds.size === 0 && !current.all
              ? null
              : { ...current, taskIds, dismissingTaskIds: dismissing }
          })
        })
    },
    [setStopping]
  )
  return useMemo(
    () => ({
      stoppingTaskIds,
      dismissingTaskIds,
      stoppingAll,
      onStop,
      ...(hasDismiss ? { onDismiss } : {})
    }),
    [stoppingTaskIds, dismissingTaskIds, stoppingAll, onStop, hasDismiss, onDismiss]
  )
}
