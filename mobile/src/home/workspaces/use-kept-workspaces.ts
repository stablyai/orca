import { useLayoutEffect, useMemo, useRef } from 'react'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'

type InfoByComputer = Readonly<Record<string, HostWorktreeInfo>>

/** Each computer's latest list, kept while the computer is away or its list is read again. */
export function useKeptWorkspaces(worktreeInfo: InfoByComputer): InfoByComputer {
  const last = useRef<InfoByComputer>({})
  const shown = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(worktreeInfo).map(([id, info]) => [
          id,
          info.rows ? info : (last.current[id] ?? info)
        ])
      ),
    [worktreeInfo]
  )
  useLayoutEffect(() => {
    last.current = shown
  }, [shown])
  return shown
}
