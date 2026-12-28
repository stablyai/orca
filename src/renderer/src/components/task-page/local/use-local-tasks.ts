import { useCallback, useEffect, useState } from 'react'
import type {
  LocalTask,
  LocalTaskCreateInput,
  LocalTaskPatch,
  LocalTaskStatus
} from '../../../../../shared/work-items/local-task'

/** `tasks` is null when the saved tasks could not be read. */
type LoadedLocalTasks = { projectId: string; tasks: LocalTask[] | null }

export type LocalTaskChangeResult = 'saved' | 'missing' | 'failed'

export function useLocalTasks(projectId: string | null) {
  const [loaded, setLoaded] = useState<LoadedLocalTasks | null>(null)
  const [loadCount, setLoadCount] = useState(0)

  useEffect(() => {
    if (!projectId) {
      return
    }
    let current = true
    const show = (tasks: LocalTask[] | null): void => {
      if (current) {
        setLoaded({ projectId, tasks })
      }
    }
    window.api.localTasks.list({ projectId }).then(show, (error: unknown) => {
      console.error('Failed to load local tasks:', error)
      show(null)
    })
    return () => {
      current = false
    }
  }, [projectId, loadCount])

  const changeShownTasks = useCallback(
    (change: (tasks: LocalTask[]) => LocalTask[]): void => {
      setLoaded((shown) =>
        shown?.tasks && shown.projectId === projectId
          ? { ...shown, tasks: change(shown.tasks) }
          : shown
      )
    },
    [projectId]
  )

  const createTask = async (input: LocalTaskCreateInput): Promise<LocalTaskChangeResult> => {
    if (!projectId) {
      return 'failed'
    }
    try {
      const created = await window.api.localTasks.create({ projectId, ...input })
      changeShownTasks((tasks) => [...tasks, created])
      return 'saved'
    } catch (error) {
      console.error('Failed to create local task:', error)
      return 'failed'
    }
  }

  const updateTask = async (id: number, patch: LocalTaskPatch): Promise<LocalTaskChangeResult> => {
    if (!projectId) {
      return 'failed'
    }
    try {
      const updated = await window.api.localTasks.update({ projectId, id, ...patch })
      changeShownTasks((tasks) =>
        updated
          ? tasks.map((task) => (task.id === id ? updated : task))
          : tasks.filter((task) => task.id !== id)
      )
      return updated ? 'saved' : 'missing'
    } catch (error) {
      console.error('Failed to update local task:', error)
      return 'failed'
    }
  }

  const moveTask = async (
    task: LocalTask,
    status: LocalTaskStatus
  ): Promise<LocalTaskChangeResult> => {
    const show = (from: LocalTaskStatus, to: LocalTaskStatus): void =>
      changeShownTasks((tasks) =>
        tasks.map((shown) =>
          shown.id === task.id && shown.status === from ? { ...shown, status: to } : shown
        )
      )
    show(task.status, status)
    const result = await updateTask(task.id, { status })
    if (result === 'failed') {
      // Only this card goes back; other tasks may have changed while the move was saving.
      show(status, task.status)
    }
    return result
  }

  const deleteTask = async (id: number): Promise<LocalTaskChangeResult> => {
    if (!projectId) {
      return 'failed'
    }
    try {
      const deleted = await window.api.localTasks.delete({ projectId, id })
      changeShownTasks((tasks) => tasks.filter((task) => task.id !== id))
      return deleted ? 'saved' : 'missing'
    } catch (error) {
      console.error('Failed to delete local task:', error)
      return 'failed'
    }
  }

  const shown = loaded?.projectId === projectId ? loaded : null
  return {
    localTasks: shown?.tasks ?? null,
    localTasksUnreadable: shown?.tasks === null,
    reloadLocalTasks: () => setLoadCount((count) => count + 1),
    createTask,
    updateTask,
    moveTask,
    deleteTask
  }
}
