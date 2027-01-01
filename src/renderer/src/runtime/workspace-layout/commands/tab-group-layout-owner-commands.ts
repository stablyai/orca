// Main frames/reconnect snapshots draw moves and select them unless selection changed; divider ratios persist on release.

import { useAppStore } from '@/store/index'
import type { TabSplitDirection } from '@/store/slices/tabs/tabs-slice-contract'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import type { WindowLayoutCommand } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { isPaneColumnSplitDropNoOp } from '#shared/workspace-layout/tab-groups/pane-column-split-drop-no-op'
import { sameStringArray } from '@/runtime/web-session-tabs-sync/snapshots/state-equality-core'
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { mirrorWebRuntimeTabMove } from '../../web-session-tabs-sync/placement/web-runtime-tab-move-mirror'
import {
  expectMovedTabSelection,
  type MovedTabSelection
} from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { tabSelectionKey } from '@/store/slices/tabs/moved-tab-selection'
import { layoutFramesFlowing } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { splitRatioIntentAt } from '#shared/workspace-layout/tab-groups/split-ratio-intents'
import { collectTabGroupLayoutGroupIds } from '#shared/workspace-layout/tab-groups/tab-group-moves'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { serverTabCount } from '@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs'
import { tabOrderAnchor } from '#shared/workspace-layout/tab-groups/tab-order'

export type TabDrop =
  | { kind: 'reorder'; tabId: string; groupId: string; tabOrder: string[] }
  | { kind: 'move'; tabId: string; groupId: string; index?: number }
  | { kind: 'split'; tabId: string; groupId: string; direction: TabSplitDirection }

/** A caller that selects the moved tab itself: it hears main refuse, and decides whether a move main
 *  hands back is still wanted. It watches the store for the drawn move. */
export type TabDropCompletion = {
  refused: () => void
  moveHere: (move: () => void) => void
}

type TabReorder = Extract<TabDrop, { kind: 'reorder' }>

/** Per group of a viewed workspace with reorders its host has not answered: the last order it holds. */
const unansweredReorders = new Map<
  string,
  { held: string[]; drawn: string[] | undefined; waiting: number; refused: boolean }
>()

/** Reorder within one group via main when it owns layout, else locally with the web-runtime mirror; true means main took it. */
export function reorderTabInGroup(worktreeId: string, reorder: TabReorder): boolean {
  if (dropTabThroughLayoutOwner(worktreeId, reorder)) {
    return true
  }
  const { groupId, tabId, tabOrder } = reorder
  const orderNow = (): string[] | undefined =>
    useAppStore.getState().groupsByWorktree[worktreeId]?.find(({ id }) => id === groupId)?.tabOrder
  const before = orderNow() ?? []
  useAppStore.getState().reorderUnifiedTabs(groupId, tabOrder, { worktreeId })
  const answered = mirrorWebRuntimeTabMove({
    kind: 'reorder',
    worktreeId,
    tabId,
    targetGroupId: groupId,
    tabOrder
  })
  if (!isPersonWorkspaceKey(worktreeId)) {
    return false
  }
  // A viewed workspace's order is its person's: what their host refused is not left drawn.
  const key = `${worktreeId}\0${groupId}`
  const reorders = unansweredReorders.get(key) ?? {
    held: before,
    drawn: undefined,
    waiting: 0,
    refused: false
  }
  unansweredReorders.set(key, reorders)
  reorders.drawn = orderNow()
  reorders.waiting += 1
  void answered.then((accepted) => {
    reorders.waiting -= 1
    if (accepted) {
      reorders.held = tabOrder
    } else {
      reorders.refused = true
    }
    if (reorders.waiting > 0) {
      return
    }
    unansweredReorders.delete(key)
    if (reorders.refused && sameStringArray(orderNow() ?? [], reorders.drawn ?? [])) {
      useAppStore.getState().reorderUnifiedTabs(groupId, reorders.held, {
        worktreeId,
        layoutOwnerHandled: true,
        recordInteraction: false
      })
    }
  })
  return false
}

/** Send drops to main; refusal leaves tabs in place, while false delegates skipped or paired-server drops to the caller. */
export function dropTabThroughLayoutOwner(
  worktreeId: string,
  drop: TabDrop,
  completion?: TabDropCompletion,
  pending?: { moves: Map<string, { forget: () => void }>; key: string; current: () => boolean }
): boolean {
  const command = tabDropCommandFor(worktreeId, drop)
  if (!command) {
    return false
  }
  const forget = completion ? () => {} : expectSelectionAfterMove(worktreeId, drop)
  const previous = pending?.moves.get(pending.key)
  if (previous) {
    previous.forget = forget
    return true
  }
  const entry = { forget }
  pending?.moves.set(pending.key, entry)
  const settle = (clearSelection = true) => {
    if (pending?.moves.get(pending.key) === entry) {
      pending.moves.delete(pending.key)
    }
    if (clearSelection) {
      entry.forget()
    }
  }
  const sent = sendLayoutCommandToOwner(worktreeId, command, {
    // Forget after the answering frame; without a stream, retain selection intent for the reconnect snapshot.
    apply: (_result, origin) => {
      settle(layoutFramesFlowing(origin.framesKey))
    },
    asToday: () => {
      settle()
      if (pending && !pending.current()) {
        return
      }
      if (completion) {
        completion.moveHere(() => applyTabDropAsToday(worktreeId, drop))
      } else {
        applyTabDropAsToday(worktreeId, drop)
      }
    },
    refused: () => {
      settle()
      completion?.refused()
    }
  })
  if (!sent) {
    settle()
  }
  return sent
}

/** Select a moved tab when its frame arrives, unless the user selected elsewhere. */
function expectSelectionAfterMove(worktreeId: string, drop: TabDrop): () => void {
  const state = useAppStore.getState()
  const fromGroupId = state.unifiedTabsByWorktree[worktreeId]?.find(
    (tab) => tab.id === drop.tabId
  )?.groupId
  if (drop.kind === 'reorder' || !fromGroupId) {
    return () => {}
  }
  const intent: MovedTabSelection = { worktreeId, tabId: drop.tabId, fromGroupId, selection: null }
  const forget = expectMovedTabSelection(intent)
  // Why a microtask: a drag's end restores its pre-drag selection right after the drop returns.
  queueMicrotask(() => {
    intent.selection = tabSelectionKey(useAppStore.getState(), worktreeId)
  })
  return forget
}

export function tabDropCommandFor(worktreeId: string, drop: TabDrop): WindowLayoutCommand | null {
  const { tabId, groupId } = drop
  const state = useAppStore.getState()
  const groups = state.groupsByWorktree[worktreeId] ?? []
  if (drop.kind === 'split') {
    const source = groups.find((candidate) => candidate.tabOrder.includes(tabId))
    // Skip local no-ops before main can reset a split ratio.
    if (
      !source ||
      isPaneColumnSplitDropNoOp({
        sourceGroupId: source.id,
        targetGroupId: groupId,
        splitDirection: drop.direction,
        sourceTabCount: serverTabCount(worktreeId, source.tabOrder),
        layout: state.layoutByWorktree[worktreeId]
      })
    ) {
      return null
    }
    return { type: 'splitGroup', tabId, besideGroupId: groupId, direction: drop.direction }
  }
  const group = groups.find((candidate) => candidate.id === groupId)
  // Paired clients can request same-group moves, which must remain no-ops.
  if (!group || (drop.kind === 'move' && group.tabOrder.includes(tabId))) {
    return null
  }
  const order = drop.kind === 'reorder' ? drop.tabOrder : group.tabOrder
  const index =
    drop.kind === 'reorder'
      ? drop.tabOrder.indexOf(tabId)
      : Math.min(drop.index ?? group.tabOrder.length, group.tabOrder.length)
  return {
    type: 'moveTab',
    tabId,
    toGroupId: groupId,
    index,
    afterTabId: tabOrderAnchor(order, index)
  }
}

/** Apply the window-owned fallback and mirror it to the web runtime. */
export function applyTabDropAsToday(worktreeId: string, drop: TabDrop): boolean {
  const state = useAppStore.getState()
  const { tabId, groupId: targetGroupId } = drop
  if (drop.kind === 'reorder') {
    // Mark ownership handled to avoid submitting the same reorder again.
    state.reorderUnifiedTabs(targetGroupId, drop.tabOrder, { worktreeId, layoutOwnerHandled: true })
    mirrorWebRuntimeTabMove({
      kind: 'reorder',
      worktreeId,
      tabId,
      targetGroupId,
      tabOrder: drop.tabOrder
    })
    return true
  }
  if (drop.kind === 'split') {
    const splitDirection = drop.direction
    const moved = state.dropUnifiedTab(tabId, {
      worktreeId,
      groupId: targetGroupId,
      splitDirection
    })
    if (moved) {
      mirrorWebRuntimeTabMove({ kind: 'split', worktreeId, tabId, targetGroupId, splitDirection })
    }
    return moved
  }
  const { index } = drop
  const moved = state.dropUnifiedTab(tabId, {
    worktreeId,
    groupId: targetGroupId,
    ...(index === undefined ? {} : { index })
  })
  if (moved) {
    mirrorWebRuntimeTabMove({ kind: 'move-to-group', worktreeId, tabId, targetGroupId, index })
  }
  return moved
}

type GroupSplit = Extract<TabGroupLayoutNode, { type: 'split' }>

function shareGroup(left: TabGroupLayoutNode, right: TabGroupLayoutNode): boolean {
  const leftIds = collectTabGroupLayoutGroupIds(left)
  return [...collectTabGroupLayoutGroupIds(right)].some((groupId) => leftIds.has(groupId))
}

/** Closing a group promotes its sibling split to this path, so each side must keep a group it was drawn with. */
function isDrawnSplitAt(
  layout: TabGroupLayoutNode,
  drawnSplit: GroupSplit,
  nodePath: string
): boolean {
  let node = layout
  for (const segment of nodePath.length > 0 ? nodePath.split('.') : []) {
    if (node.type !== 'split') {
      return false
    }
    node = segment === 'first' ? node.first : node.second
  }
  return (
    node.type === 'split' &&
    node.direction === drawnSplit.direction &&
    shareGroup(node.first, drawnSplit.first) &&
    shareGroup(node.second, drawnSplit.second)
  )
}

/** Draw the ratio locally, then ask main to persist it; false when `drawnSplit` no longer sits at `nodePath`. */
export function setGroupRatioThroughLayoutOwner(
  worktreeId: string,
  drawnSplit: GroupSplit,
  nodePath: string,
  ratio: number
): boolean {
  const state = useAppStore.getState()
  const layout = state.layoutByWorktree[worktreeId]
  if (!layout || !isDrawnSplitAt(layout, drawnSplit, nodePath)) {
    return false
  }
  state.setTabGroupSplitRatio(worktreeId, nodePath, ratio)
  // Send split identity with the ratio so main refuses it if this path now names another split.
  const intent = splitRatioIntentAt(layout, nodePath, ratio)
  if (intent && layout !== useAppStore.getState().layoutByWorktree[worktreeId]) {
    const keep = (): void => {}
    sendLayoutCommandToOwner(
      worktreeId,
      { type: 'setGroupRatios', ratios: [intent] },
      { apply: keep, asToday: keep, drawn: true }
    )
  }
  return true
}
