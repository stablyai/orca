import { useCreationSurface } from '@/lib/workspace/creation/use-start-page-group'
import { selectStartPageFocused } from '@/lib/workspace/creation/worktree-creation-surface'

/** The start page is what the user is on, so no row counts as the one in front; in a split it can also lie beside that one. */
export function useStartPageFocused(): boolean {
  return useCreationSurface(true, selectStartPageFocused, false)
}
