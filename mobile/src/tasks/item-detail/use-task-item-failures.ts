import { useCallback, useState } from 'react'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import { taskReference } from '../task-list/task-row-lines'
import { taskItemResultKey } from './github-task-identity'

/** Leaves the item as it is, so it clears only its own earlier failure. */
export type SideAction = 'copy' | 'create'
type TaskItemFailure = {
  key: string
  name: string
  text: string
  action?: SideAction
  /** The status the change was for: an item read with it needs no failure, whoever made the change. */
  wanted?: string
}

const NONE: readonly TaskItemFailure[] = []

/** What last failed on each item. Apart from the list's own error, which every list load clears. */
export function useTaskItemFailures(hostId: string | undefined) {
  const [held, setHeld] = useState({ hostId, failures: NONE })
  // Another host's items share these names.
  if (held.hostId !== hostId) {
    setHeld({ hostId, failures: NONE })
  }
  const clearItemFailure = useCallback((key: string, action?: SideAction) => {
    const goes = (failure: TaskItemFailure) =>
      failure.key === key && (!action || failure.action === action)
    setHeld((current) =>
      current.failures.some(goes)
        ? { ...current, failures: current.failures.filter((failure) => !goes(failure)) }
        : current
    )
  }, [])
  const failItem = useCallback(
    (item: ActionableTaskItem, text: string, action?: SideAction, wanted?: string) => {
      const key = taskItemResultKey(item)
      setHeld((current) => ({
        ...current,
        failures: [
          ...current.failures.filter((failure) => failure.key !== key),
          { key, name: taskReference(item), text, action, wanted }
        ]
      }))
    },
    []
  )
  return { itemFailures: held.failures, failItem, clearItemFailure }
}
