import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import { fileTreePlace, keepFileTreePlace } from './file-tree-place'

/** The folders open in this workspace's files, from where its last visit left them. */
export function useOpenFolders(scope: string) {
  const place = useMemo(() => fileTreePlace(scope), [scope])
  // Held with the scope it was opened in, so another worktree starts at its own place without an effect.
  const [scopedExpanded, setScopedExpanded] = useState({ scope, paths: place.openFolders })
  const expanded: ReadonlySet<string> =
    scopedExpanded.scope === scope ? scopedExpanded.paths : place.openFolders
  useEffect(() => {
    if (scopedExpanded.scope === scope) {
      keepFileTreePlace(scope, { openFolders: scopedExpanded.paths })
    }
  }, [scope, scopedExpanded])
  const setExpanded = useCallback<Dispatch<SetStateAction<Set<string>>>>(
    (action) =>
      setScopedExpanded((previous) => {
        const current = previous.scope === scope ? previous.paths : fileTreePlace(scope).openFolders
        return { scope, paths: typeof action === 'function' ? action(current) : action }
      }),
    [scope]
  )
  return { place, expanded, setExpanded }
}
