import { createContext, useMemo, useState } from 'react'

export type ActivityThreadCollapseState = {
  collapsedGroupKeys: ReadonlySet<string>
  onToggleGroupCollapse: (groupKey: string) => void
}

/** Retain caller-owned collapsed groups across pane unmounts; explicit collapse props take precedence. */
export const ActivityThreadCollapseContext = createContext<ActivityThreadCollapseState | null>(null)

/** Caller-owned collapse state for a pane that unmounts, such as the sidebar Agents list. */
export function useActivityThreadCollapseState(): ActivityThreadCollapseState {
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<ReadonlySet<string>>(() => new Set())
  return useMemo(
    () => ({
      collapsedGroupKeys,
      onToggleGroupCollapse: (groupKey: string) =>
        setCollapsedGroupKeys((prev) => {
          const next = new Set(prev)
          if (next.has(groupKey)) {
            next.delete(groupKey)
          } else {
            next.add(groupKey)
          }
          return next
        })
    }),
    [collapsedGroupKeys]
  )
}
