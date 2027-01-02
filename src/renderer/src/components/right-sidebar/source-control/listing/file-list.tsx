import { createContext, useCallback, useContext, useMemo } from 'react'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { getWorkspaceFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  workspaceOwnerKeys,
  type WorktreeRuntimeOwnerState
} from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStateView, useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { SourceControlRevealContext } from './use-file-navigation'

export const FileOwnerContext =
  createContext<ReturnType<typeof getWorkspaceFileRevealOwner>>('unresolved')

export function SourceControlFileList<TRow>({
  worktreeId,
  connectionId,
  ...list
}: React.ComponentProps<typeof VirtualizedList<TRow>> & {
  worktreeId: string
  connectionId: string | null
}): React.JSX.Element {
  // All rows in this list share a host. A local and a remote checkout can have the same path.
  const selectOwner = useCallback(
    (s: WorktreeRuntimeOwnerState) =>
      getWorkspaceFileRevealOwner(s, worktreeId, {
        connectionId,
        runtimeEnvironmentId: runtimeEnvironmentIdOrLocalUnlessTwin(s, worktreeId)
      }),
    [connectionId, worktreeId]
  )
  const revealKey = useContext(SourceControlRevealContext)
  const view = useAppStateView()
  const active = useAppStateViewActive()
  // Paused folders still expose live getState(). Keep the owner from the start of the pause.
  const frozen = useMemo(
    () => (active ? ('unresolved' as const) : selectOwner(view.getState())),
    [active, selectOwner, view]
  )
  const owner = useAppStoreFieldsWhen(
    active && list.rows.length > 0,
    workspaceOwnerKeys,
    selectOwner,
    frozen
  )
  return (
    <FileOwnerContext.Provider value={owner}>
      <VirtualizedList {...list} activeRowKey={revealKey} revealActiveRowOnKeyChangeOnly />
    </FileOwnerContext.Provider>
  )
}
