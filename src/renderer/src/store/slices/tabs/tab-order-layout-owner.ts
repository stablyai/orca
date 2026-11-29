// Send group tab-order changes to main so its frame draws the new order without draw-ahead or holds.

import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import {
  tabOrderAnchor,
  tabOrderMoves
} from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import type { AppState } from '../../types'

export function sendTabOrderToLayoutOwner(
  state: AppState,
  groupId: string,
  change: { worktreeId: string; from: readonly string[]; to: readonly string[] },
  local: () => void,
  shown?: () => void
): boolean {
  const moves = tabOrderMoves(change.from, change.to)
  if (moves.length === 0) {
    return false
  }
  let applied = false
  let fellBack = false
  const onApply = (): void => {
    if (!applied) {
      applied = true
      shown?.()
    }
  }
  const onAsToday = (): void => {
    if (!fellBack) {
      fellBack = true
      local()
    }
  }
  let sentAny = false
  for (const { tabId, index } of moves) {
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
        apply: onApply,
        asToday: onAsToday
      }
    )
    if (!sent) {
      return sentAny
    }
    sentAny = true
  }
  return sentAny
}
