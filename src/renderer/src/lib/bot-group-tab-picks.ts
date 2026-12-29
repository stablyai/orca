import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { selectFrontTab } from '../store/slices/tabs/active-tab-selection'

/** Records, from the start of an open, the tabs brought in front within the split then in front,
 *  since the person may pick another and come back. Coming to another split is no pick (the open's
 *  own way home does that, and the person's split change retires it), nor is what takes a closed
 *  tab's place. */
export function watchTabPicks() {
  const picked = new Set<string>()
  let front = selectFrontTab(useAppStore.getState())
  const note = (): void => {
    const state = useAppStore.getState()
    const next = selectFrontTab(state)
    if (!next || next.id === front?.id) {
      return
    }
    if (next.groupId === front?.groupId && state.getTab(front.id) !== null) {
      picked.add(next.id)
    }
    front = next
  }
  return {
    stop: subscribeAppStoreKeys(SEAM_FRONT_TAB_FIELDS, note),
    pickedOtherThan: (...openedIds: (string | null)[]) =>
      [...picked].some((id) => !openedIds.includes(id))
  }
}

const SEAM_FRONT_TAB_FIELDS = [
  'activeView',
  'activeWorkspaceKey',
  'activeWorktreeId',
  'activeGroupIdByWorktree',
  'groupsByWorktree',
  'unifiedTabsByWorktree'
] as const

export type TabPicks = ReturnType<typeof watchTabPicks>
