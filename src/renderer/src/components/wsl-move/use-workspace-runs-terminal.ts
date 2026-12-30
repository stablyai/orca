import { useEffect, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectLivePtyIdsForWorktree } from '../sidebar/workspace-card/activity/worktree-card-status-inputs'

/** The store also lists a restored tab's saved terminal, which may be gone, so main confirms each one. */
export function useWorkspaceRunsTerminal(worktreeId: string): boolean {
  const ptyIds = useAppStoreFields(
    ['tabsByWorktree', 'ptyIdsByTabId'],
    useShallow((state) => Object.values(selectLivePtyIdsForWorktree(state, worktreeId)).flat())
  )
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    let current = true
    void Promise.all(
      ptyIds.map(async (id) => ((await window.api.pty.hasPty(id).catch(() => null)) ? [id] : []))
    ).then((ids) => {
      if (current) {
        setRunning(new Set(ids.flat()))
      }
    })
    return () => {
      current = false
    }
  }, [ptyIds])
  return ptyIds.some((id) => running.has(id))
}
