// Hold drag-end teardown until main's answering move/split/reorder frame flushes for one store write and one React commit.

import { useAppStore } from '@/store/index'
import type { TabDragActivationSnapshot } from '@/store/slices/tabs/tabs-slice-contract'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import {
  expectMovedTabSelection,
  holdDragEndForFrame
} from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { tabSelectionKey } from '@/store/slices/tabs/moved-tab-selection'
import { restoreDragActivationSnapshotPatch } from '@/store/slices/tabs/tabs-drag-preview-actions'
import {
  LOCAL_LAYOUT_STREAM,
  layoutFramesFlowing
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import {
  applyTabDropAsToday,
  tabDropCommandFor,
  type TabDrop
} from './tab-group-layout-owner-commands'
import { beginWebSessionTerminalUserMove } from '@/runtime/web-session-tabs-sync/placement/web-runtime-tab-move-mirror'

/** A drag drop whose pointerup teardown waits for main's answering frame so drag-end and move commit once. */
export type HeldTabDragEnd = {
  snapshot: TabDragActivationSnapshot | null
  /** Main's frame flushed the drop (and restored `snapshot` in the same store write if unchanged). */
  onFrame: () => void
  /** Main replied without a matching frame change, refused, or handed the drop back to the window. */
  onSettled: (outcome: 'applied' | 'refused' | 'asToday', moveAsToday?: () => boolean) => void
}

function dropShownInPublishedLayout(
  layout: PublishedWorkspaceLayout | undefined,
  drop: TabDrop,
  fromGroupId: string | undefined,
  fromIndex: number
): boolean {
  if (!layout) {
    return false
  }
  if (drop.kind === 'move') {
    return layout.groups.some(
      (group) => group.id === drop.groupId && group.tabIds.includes(drop.tabId)
    )
  }
  if (drop.kind === 'split') {
    return layout.groups.some(
      (group) => group.id !== fromGroupId && group.tabIds.includes(drop.tabId)
    )
  }
  const group = layout.groups.find((candidate) => candidate.id === drop.groupId)
  if (!group) {
    return false
  }
  const matchesExactOrder =
    group.tabIds.length === drop.tabOrder.length &&
    group.tabIds.every((id, index) => id === drop.tabOrder[index])
  return matchesExactOrder || group.tabIds.indexOf(drop.tabId) !== fromIndex
}

/**
 * Send a drag drop to main and hold drag-end teardown until the answering frame flushes so the
 * pre-drag restore, frame move, selection, and drag teardown commit once.
 * Returns a cancel function when held, or null when the caller should commit via the normal path.
 */
export function holdTabDropThroughLayoutOwner(
  worktreeId: string,
  drop: TabDrop,
  dragEnd: HeldTabDragEnd
): (() => void) | null {
  const state = useAppStore.getState()
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
  const framesKey = environmentId ?? LOCAL_LAYOUT_STREAM
  if (!layoutFramesFlowing(framesKey)) {
    return null
  }
  const command = tabDropCommandFor(worktreeId, drop)
  if (!command) {
    return null
  }
  const fromGroupId = state.unifiedTabsByWorktree[worktreeId]?.find(
    (tab) => tab.id === drop.tabId
  )?.groupId
  const fromIndex =
    drop.kind === 'reorder'
      ? ((state.groupsByWorktree[worktreeId] ?? [])
          .find((group) => group.id === drop.groupId)
          ?.tabOrder.indexOf(drop.tabId) ?? -1)
      : -1
  const previewSelectionKey = tabSelectionKey(state, worktreeId)
  const restoredPatch = dragEnd.snapshot
    ? restoreDragActivationSnapshotPatch(state, worktreeId, dragEnd.snapshot)
    : {}
  const restoredState =
    Object.keys(restoredPatch).length > 0 ? { ...state, ...restoredPatch } : state
  const restoredSelectionKey = tabSelectionKey(restoredState, worktreeId)
  const forgetSelection =
    drop.kind !== 'reorder' && fromGroupId
      ? expectMovedTabSelection({
          worktreeId,
          tabId: drop.tabId,
          fromGroupId,
          selection: restoredSelectionKey
        })
      : () => {}
  let settled = false
  const dropHold = holdDragEndForFrame({
    worktreeId,
    snapshot: dragEnd.snapshot,
    previewSelectionKey,
    matches: (layout) => dropShownInPublishedLayout(layout, drop, fromGroupId, fromIndex),
    onSelectionSuperseded: forgetSelection,
    resolve: () => {
      if (settled) {
        return
      }
      settled = true
      dragEnd.onFrame()
    }
  })
  const pendingMove = beginWebSessionTerminalUserMove(worktreeId, drop.tabId)
  const sent = sendLayoutCommandToOwner(worktreeId, command, {
    apply: (_result, origin) => {
      pendingMove.commit()
      if (layoutFramesFlowing(origin.framesKey)) {
        forgetSelection()
      }
      if (!settled) {
        settled = true
        dropHold()
        dragEnd.onSettled('applied')
      }
    },
    asToday: () => {
      try {
        forgetSelection()
        if (!settled) {
          settled = true
          dropHold()
          dragEnd.onSettled('asToday', () => applyTabDropAsToday(worktreeId, drop))
        } else {
          applyTabDropAsToday(worktreeId, drop)
        }
      } finally {
        pendingMove.cancel()
      }
    },
    refused: () => {
      pendingMove.cancel()
      forgetSelection()
      if (!settled) {
        settled = true
        dropHold()
        dragEnd.onSettled('refused')
      }
    }
  })
  if (!sent) {
    pendingMove.cancel()
    dropHold()
    forgetSelection()
    return null
  }
  return () => {
    if (settled) {
      return
    }
    settled = true
    dropHold()
  }
}
