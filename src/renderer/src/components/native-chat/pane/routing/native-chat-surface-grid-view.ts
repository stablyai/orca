import type { AppState } from '@/store/types'
import { focusWorkspaceGridViewMember } from '@/lib/workspace/grid-view/workspace-grid-view-actions'
import type { ShownNativeChatSurfaceEntry } from './native-chat-surface-slots'

type Entries = readonly ShownNativeChatSurfaceEntry[]
type EntriesSelector = (
  state: AppState,
  activeWorktreeId: string | null,
  isTerminalViewActive: boolean
) => Entries

type PeerSelection = { select: EntriesSelector; source: Entries | null; entries: Entries }

/**
 * Adds the chats of grid view members shown beside the active workspace. Each member gets its own
 * memoized selector, so an unrelated store write still returns the previous array.
 */
export function withGridViewPeers(
  createSelector: () => EntriesSelector
): (
  state: AppState,
  activeWorktreeId: string | null,
  isTerminalViewActive: boolean,
  gridViewPeerIds: readonly string[] | undefined
) => Entries {
  const selectActive = createSelector()
  const peers = new Map<string, PeerSelection>()
  let previous: { parts: Entries[]; entries: Entries } | null = null
  return (state, activeWorktreeId, isTerminalViewActive, gridViewPeerIds) => {
    const activeEntries = selectActive(state, activeWorktreeId, isTerminalViewActive)
    if (!gridViewPeerIds || gridViewPeerIds.length === 0) {
      peers.clear()
      previous = null
      return activeEntries
    }
    for (const peerId of peers.keys()) {
      if (!gridViewPeerIds.includes(peerId)) {
        peers.delete(peerId)
      }
    }
    const parts = [activeEntries]
    for (const peerId of gridViewPeerIds) {
      // Why: the active selector already shows a member that is mid-handoff.
      if (activeEntries.some((entry) => entry.worktreeId === peerId)) {
        continue
      }
      let peer = peers.get(peerId)
      if (!peer) {
        peer = { select: createSelector(), source: null, entries: [] }
        peers.set(peerId, peer)
      }
      const source = peer.select(state, peerId, isTerminalViewActive)
      if (source !== peer.source) {
        peer.source = source
        // Why: a cell beside the focused one shows its chats, but only the focused cell takes the keyboard.
        peer.entries = source
          .filter((entry) => entry.worktreeId === peerId)
          .map((entry) => ({ ...entry, isFocusedGroup: false }))
      }
      parts.push(peer.entries)
    }
    if (
      previous &&
      previous.parts.length === parts.length &&
      previous.parts.every((part, index) => part === parts[index])
    ) {
      return previous.entries
    }
    previous = { parts, entries: parts.flat() }
    return previous.entries
  }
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
