// Mirror window-set tab order to main so the subsequent save cannot reorder anchored creates or paired-client moves.

import { releaseLayoutApplyHolds } from '@/runtime/workspace-layout/commands/layout-apply-hold-release'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { holdDrawnTabs } from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import {
  tabOrderAnchor,
  tabOrderMoves
} from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import type { AppState } from '../../types'

export function recordTabOrderInLayoutOwner(
  state: AppState,
  groupId: string,
  change: { worktreeId: string; from: readonly string[]; to: readonly string[] }
): void {
  const moves = tabOrderMoves(change.from, change.to)
  if (moves.length === 0) {
    return
  }
  // Hold the whole reordered group until all moves settle so intermediate moveTab frames do not churn sibling sortOrders.
  const groupHold = releaseLayoutApplyHolds('moveTab', [
    holdDrawnTabs([{ workspace: change.worktreeId, ids: change.to }])
  ])
  let remaining = 1
  let pendingReplies = 1
  const settle = (): void => {
    if (--remaining === 0) {
      groupHold.release()
    }
  }
  const onReplied = (): void => {
    if (--pendingReplies === 0) {
      groupHold.replied()
    }
  }
  for (const { tabId, index } of moves) {
    remaining++
    pendingReplies++
    let didReply = false
    const markReplied = (): void => {
      if (!didReply) {
        didReply = true
        onReplied()
      }
    }
    const finish = (): void => {
      markReplied()
      settle()
    }
    const sent = sendLayoutApply(
      state,
      change.worktreeId,
      {
        type: 'moveTab',
        tabId,
        toGroupId: groupId,
        index,
        // Each step leaves `to`'s prefix through `index` in place.
        afterTabId: tabOrderAnchor(change.to, index)
      },
      {
        apply: finish,
        asToday: finish,
        refused: finish,
        replied: markReplied
      }
    )
    if (!sent) {
      remaining--
      pendingReplies--
    }
  }
  onReplied()
  settle()
}
