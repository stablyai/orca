// Lets the bots' UI, in a layer above, see a host's tab lists around their going into the store.
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'

export type AppliedTabList = Pick<
  RuntimeMobileSessionTabsResult,
  'worktree' | 'tabs' | 'chatsTakenBack'
>
/** Called before the lists are applied, and what it returns after. */
type AppliedTabListsWatch = (lists: readonly AppliedTabList[]) => () => void

let watch: AppliedTabListsWatch | null = null

export function watchAppliedTabLists(next: AppliedTabListsWatch): () => void {
  watch = next
  return () => {
    if (watch === next) {
      watch = null
    }
  }
}

export function applyTabListsWatched(lists: readonly AppliedTabList[], apply: () => void): void {
  const applied = watch?.(lists)
  apply()
  applied?.()
}
