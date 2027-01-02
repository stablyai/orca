import { create } from 'zustand'

type Expansion = {
  worktreeId: string
  groupId: string
  visibleTabId: string
  restore: () => void
  /** Stops watching for a reason to restore, so another pane can take over. */
  release: () => void
}

/** The split pane that fills its workspace, hiding the panes beside it. */
export const usePaneExpansion = create<Expansion | null>(() => null)

export function readExpandedTabGroup(worktreeId: string): string | undefined {
  const current = usePaneExpansion.getState()
  return current?.worktreeId === worktreeId ? current.groupId : undefined
}
