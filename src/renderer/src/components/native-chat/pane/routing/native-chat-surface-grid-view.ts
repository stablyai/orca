import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '@/store/types'
import { focusWorkspaceGridViewMember } from '@/lib/workspace/grid-view/workspace-grid-view-actions'

type GridViewPeerInputs = {
  worktreeId: string
  tabs: readonly Tab[]
  groups: readonly TabGroup[]
  activeGroupId: string | undefined
}

const NO_PEERS: readonly GridViewPeerInputs[] = []
const NO_TABS: readonly Tab[] = []
const NO_GROUPS: readonly TabGroup[] = []

/** Grid view members shown beside the active workspace, minus any the active or handoff entries already cover. */
export function readGridViewPeers(
  state: Pick<AppState, 'unifiedTabsByWorktree' | 'groupsByWorktree' | 'activeGroupIdByWorktree'>,
  worktreeIds: readonly string[] | undefined,
  coveredWorktreeIds: readonly (string | null)[]
): readonly GridViewPeerInputs[] {
  const peerIds = worktreeIds?.filter((id) => !coveredWorktreeIds.includes(id))
  if (!peerIds || peerIds.length === 0) {
    return NO_PEERS
  }
  return peerIds.map((worktreeId) => ({
    worktreeId,
    tabs: state.unifiedTabsByWorktree[worktreeId] ?? NO_TABS,
    groups: state.groupsByWorktree[worktreeId] ?? NO_GROUPS,
    activeGroupId: state.activeGroupIdByWorktree[worktreeId]
  }))
}

export function sameGridViewPeers(
  a: readonly GridViewPeerInputs[],
  b: readonly GridViewPeerInputs[]
): boolean {
  return (
    a.length === b.length &&
    a.every((peer, index) => {
      const other = b[index]!
      return (
        peer.worktreeId === other.worktreeId &&
        peer.tabs === other.tabs &&
        peer.groups === other.groups &&
        peer.activeGroupId === other.activeGroupId
      )
    })
  )
}

/** This host renders outside the grid view cells, so a shown chat's press or focus must focus its cell. */
export function focusChatOwningGroup(
  focusGroup: (worktreeId: string, groupId: string) => void,
  worktreeId: string,
  groupId: string,
  isShown: boolean
): void {
  if (isShown) {
    focusWorkspaceGridViewMember(worktreeId)
  }
  focusGroup(worktreeId, groupId)
}
