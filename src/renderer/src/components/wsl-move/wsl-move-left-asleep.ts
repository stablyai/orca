/** Workspaces an earlier refused try of the open dialog left asleep; a retry finds nothing live there to name. */
import { create } from 'zustand'
import { useAppStore } from '@/store'
import type { WslMoveResult } from '../../../../shared/wsl-move/wsl-move-driver-types'

export const useWslMoveLeftAsleep = create<{ workspaceIds: string[] }>()(() => ({
  workspaceIds: []
}))

export function keepLeftAsleepFor(sameDialog: boolean): void {
  if (!sameDialog) {
    useWslMoveLeftAsleep.setState({ workspaceIds: [] })
  }
}

export function withLeftAsleep(result: WslMoveResult): WslMoveResult {
  if (result.outcome !== 'refused') {
    return result
  }
  const { tabsByWorktree, ptyIdsByTabId } = useAppStore.getState()
  // The dialog can be hidden while a move runs, so the user may have opened one since.
  const stillAsleep = useWslMoveLeftAsleep
    .getState()
    .workspaceIds.filter((id) =>
      (tabsByWorktree[id] ?? []).every((tab) => !ptyIdsByTabId[tab.id]?.length)
    )
  const workspaceIds = [...new Set([...stillAsleep, ...(result.putToSleepWorkspaceIds ?? [])])]
  useWslMoveLeftAsleep.setState({ workspaceIds })
  return workspaceIds.length > 0 ? { ...result, putToSleepWorkspaceIds: workspaceIds } : result
}
