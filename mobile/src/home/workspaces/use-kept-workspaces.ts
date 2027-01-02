import { useLayoutEffect, useMemo, useRef } from 'react'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'

type InfoByComputer = Readonly<Record<string, HostWorktreeInfo>>

/** Each computer's latest list, kept while the computer is away or its list is read again. */
export function useKeptWorkspaces(worktreeInfo: InfoByComputer): InfoByComputer {
  const last = useRef<InfoByComputer>({})
  const shown = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(worktreeInfo).map(([id, info]) => {
          const kept = info.rows ? undefined : last.current[id]
          return [id, kept ? { ...kept, catalogUnavailable: info.catalogUnavailable } : info]
        })
      ),
    [worktreeInfo]
  )
  useLayoutEffect(() => {
    last.current = shown
  }, [shown])
  return shown
}
