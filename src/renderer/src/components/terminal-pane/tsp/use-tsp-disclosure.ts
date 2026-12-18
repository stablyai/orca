// Fold state the program owns: a click flips it at once, and the program's next value wins.
import { createContext, useCallback, useContext, useState } from 'react'
import { useTspDispatch } from './tsp-render-context'

/** Collapsed state of `id` (or its `key` part), echoing the program's value until the user toggles. */
export function useTspDisclosure(
  id: string,
  programCollapsed: boolean,
  key?: string
): [collapsed: boolean, toggle: () => void] {
  const dispatch = useTspDispatch()
  const [local, setLocal] = useState<{ from: boolean; value: boolean } | null>(null)
  // A local flip holds only until the program sends a different value.
  const collapsed = local && local.from === programCollapsed ? local.value : programCollapsed
  const toggle = useCallback(() => {
    const next = !collapsed
    setLocal({ from: programCollapsed, value: next })
    dispatch(
      key === undefined
        ? { ev: 'toggle', id, collapsed: next }
        : { ev: 'toggle', id, collapsed: next, key }
    )
  }, [collapsed, dispatch, id, key, programCollapsed])
  return [collapsed, toggle]
}

/** Whether the enclosing tool card is expanded; `preview: "children"` bodies clamp their own output while it is not. */
export const TspPreviewExpandedContext = createContext(true)

export function useTspPreviewExpanded(): boolean {
  return useContext(TspPreviewExpandedContext)
}
