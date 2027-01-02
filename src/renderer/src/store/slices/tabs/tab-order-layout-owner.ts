// Send group tab-order changes to main so its frame draws the new order without draw-ahead or holds.

import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { pairedFloatingChatIds } from '@/runtime/web-session-tabs-sync/identity/mirror-row-ownership'
import { tabOrderAnchor, tabOrderMoves } from '#shared/workspace-layout/tab-groups/tab-order'
import type { AppState } from '../../types'

export function sendTabOrderToLayoutOwner(
  state: AppState,
  groupId: string,
  change: { worktreeId: string; from: readonly string[]; to: readonly string[] },
  local: () => void,
  shown?: () => void
): boolean {
  // Main places only its own tabs; a paired computer's chats keep the place drawn here.
  const paired = pairedFloatingChatIds(state, change.worktreeId)
  const [from, to] = [change.from, change.to].map((order) => order.filter((id) => !paired.has(id)))
  const drawnHere = from.length < change.from.length
  if (drawnHere) {
    local()
  }
  const moves = tabOrderMoves(from, to)
  if (moves.length === 0) {
    return drawnHere
  }
  let applied = drawnHere
  let fellBack = drawnHere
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
  const handlers = { apply: onApply, asToday: onAsToday }
  const steps = moves.map(({ tabId, index }) => ({
    tabId,
    index,
    // Each step leaves `to`'s prefix through `index` in place.
    afterTabId: tabOrderAnchor(to, index)
  }))
  // One reorder, one command: main applies its steps in one write and draws them in one frame.
  // A paired server's main takes the steps one by one, as it always has.
  if (
    steps.length > 1 &&
    sendLayoutApply(
      state,
      change.worktreeId,
      { type: 'moveTabs', toGroupId: groupId, moves: steps },
      handlers
    )
  ) {
    return true
  }
  let sentAny = false
  for (const step of steps) {
    const sent = sendLayoutApply(
      state,
      change.worktreeId,
      { type: 'moveTab', toGroupId: groupId, ...step },
      handlers
    )
    if (!sent) {
      return sentAny
    }
    sentAny = true
  }
  return sentAny
}
