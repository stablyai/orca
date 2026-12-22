// Fold state the program owns: a click flips it at once, and the program's next value wins.
import { createContext, useCallback, useContext } from 'react'
import { useTspDispatch } from './tsp-render-context'
import { useTspLocalOverride } from './use-tsp-local-override'

/** Collapsed state of `id` (or its `key` part), echoing the program's value until the user toggles. */
export function useTspDisclosure(
  id: string,
  programCollapsed: boolean,
  key?: string
): [collapsed: boolean, toggle: () => void] {
  const dispatch = useTspDispatch()
  const [collapsed, setCollapsed] = useTspLocalOverride(programCollapsed)
  const toggle = useCallback(() => {
    const next = !collapsed
    setCollapsed(next)
    dispatch(
      key === undefined
        ? { ev: 'toggle', id, collapsed: next }
        : { ev: 'toggle', id, collapsed: next, key }
    )
  }, [collapsed, dispatch, id, key, setCollapsed])
  return [collapsed, toggle]
}

/** Whether the enclosing tool card is expanded; `preview: "children"` bodies clamp their own output while it is not. */
export const TspPreviewExpandedContext = createContext(true)

export function useTspPreviewExpanded(): boolean {
  return useContext(TspPreviewExpandedContext)
}
