import { useCallback, useState } from 'react'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import { taskReference } from '../task-list/task-row-lines'
import { taskItemIdentity } from './github-task-identity'

export type TaskItemFailure = { key: string; name: string; text: string }

const NONE: readonly TaskItemFailure[] = []

/** Each item's last refused action. Apart from the list's own error, which every list load clears. */
export function useTaskItemFailures(hostId: string | undefined) {
  const [held, setHeld] = useState({ hostId, failures: NONE })
  // Another host's items share these names.
  if (held.hostId !== hostId) {
    setHeld({ hostId, failures: NONE })
  }
  const clearItemFailure = useCallback((key: string) => {
    setHeld((current) =>
      current.failures.some((failure) => failure.key === key)
        ? { ...current, failures: current.failures.filter((failure) => failure.key !== key) }
        : current
    )
  }, [])
  const failItem = useCallback((item: ActionableTaskItem, text: string) => {
    const key = taskItemIdentity(item)
    setHeld((current) => ({
      ...current,
      failures: [
        ...current.failures.filter((failure) => failure.key !== key),
        { key, name: taskReference(item), text }
      ]
    }))
  }, [])
  return { itemFailures: held.failures, failItem, clearItemFailure }
}
