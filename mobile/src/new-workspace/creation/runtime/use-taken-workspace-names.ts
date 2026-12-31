import { useMemo, useState } from 'react'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  buildRetiredWorktreeNamesRefreshKey,
  useRetiredWorktreeNames
} from '../../../worktree/catalog/use-retired-worktree-names'

/** Paths in use and names the host has retired, which a generated name avoids. */
export function useTakenWorkspaceNames(
  client: RpcClient | null,
  repoId: string | undefined,
  existingWorktrees: readonly { path: string }[] | undefined
) {
  const existingWorktreePaths = useMemo(
    () => existingWorktrees?.map((row) => row.path).filter((path) => typeof path === 'string'),
    [existingWorktrees]
  )
  const pathsKey = useMemo(
    () => buildRetiredWorktreeNamesRefreshKey(existingWorktreePaths),
    [existingWorktreePaths]
  )
  // The first rows to arrive retire no name; only a later change to them can.
  const [firstPathsKey, setFirstPathsKey] = useState('')
  if (!firstPathsKey && pathsKey) {
    setFirstPathsKey(pathsKey)
  }
  const refreshKey = pathsKey === firstPathsKey ? '' : `paths:${pathsKey}`
  const retiredWorktreeNames = useRetiredWorktreeNames(client, repoId, refreshKey)
  return { existingWorktreePaths, retiredWorktreeNames }
}
