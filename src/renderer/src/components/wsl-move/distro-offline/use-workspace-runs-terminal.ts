import { useEffect, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectLivePtyIdsForWorktree } from '../../sidebar/workspace-card/activity/worktree-card-status-inputs'

/** The store also lists a restored tab's saved terminal, which may be gone, so main confirms each one. */
export function useWorkspaceRunsTerminal(worktreeId: string): boolean {
  const ptyIds = useAppStoreFields(
    ['tabsByWorktree', 'ptyIdsByTabId'],
    useShallow((state) => Object.values(selectLivePtyIdsForWorktree(state, worktreeId)).flat())
  )
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const known = new Map<string, boolean>()
    const note = (id: string, runs: boolean): void => {
      if (ptyIds.includes(id)) {
        known.set(id, runs)
        setRunning(new Set(ptyIds.filter((ptyId) => known.get(ptyId))))
      }
    }
    // A parked pane keeps its ended terminal listed, and an attach may follow an unanswered check.
    const stopSpawned = window.api.pty.onSpawned(({ id }) => note(id, true))
    const stopExit = window.api.pty.onExit(({ id }) => note(id, false))
    let current = true
    for (const id of ptyIds) {
      void window.api.pty
        .hasPty(id)
        .catch(() => null)
        .then((runs) => {
          if (current && !known.has(id)) {
            note(id, runs === true)
          }
        })
    }
    return () => {
      current = false
      stopSpawned()
      stopExit()
    }
  }, [ptyIds])
  return ptyIds.some((id) => running.has(id))
}
