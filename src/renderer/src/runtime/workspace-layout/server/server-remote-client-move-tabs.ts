import type { CommandOf } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../commands/layout-apply-send'
import type { ServerLayoutApplyRoute } from './server-layout-apply-routes'

export type ServerMoveTabsDrawn = {
  groupsByWorktree?: Readonly<
    Record<string, readonly { id: string; tabOrder: readonly string[] }[]>
  >
  unifiedTabsByWorktree?: Readonly<Record<string, readonly { id: string }[]>>
}

function drawnGroupOrderForMove(
  drawn: ServerMoveTabsDrawn,
  worktreeId: string,
  groupId: string
): string[] | undefined {
  const order = drawn.groupsByWorktree?.[worktreeId]?.find(
    (group) => group.id === groupId
  )?.tabOrder
  const rows = drawn.unifiedTabsByWorktree?.[worktreeId]
  if (!order || !rows) {
    return undefined
  }
  const ids = new Set(rows.map((tab) => tab.id))
  return order.filter((id) => ids.has(id))
}

/** Translate moveTabs steps skipping desktop-only tabs so server indices and anchors match the drawn order. */
export function translateMoveTabsSteps(
  command: Extract<WindowLayoutCommand, { type: 'moveTabs' }>,
  worktreeId: string,
  route: ServerLayoutApplyRoute,
  drawn: ServerMoveTabsDrawn
): CommandOf<'moveTabs'>['moves'] | null {
  const drawnOrder = drawnGroupOrderForMove(drawn, worktreeId, command.toGroupId)
  let simulatedOrder = drawnOrder ? [...drawnOrder] : null
  const moves: CommandOf<'moveTabs'>['moves'] = []
  for (const move of command.moves) {
    const tabId = route.serverTabId(move.tabId)
    if (!tabId) {
      return null
    }
    if (simulatedOrder) {
      const others = simulatedOrder.filter((id) => id !== move.tabId)
      const after = move.afterTabId ? others.indexOf(move.afterTabId) : -1
      const slot =
        move.afterTabId === null
          ? 0
          : after !== -1
            ? after + 1
            : Math.min(Math.max(move.index, 0), others.length)
      const serverBefore = others.slice(0, slot).flatMap((id) => route.serverTabId(id) ?? [])
      moves.push({
        ...move,
        tabId,
        index: serverBefore.length,
        afterTabId: serverBefore.at(-1) ?? null
      })
      simulatedOrder = [...others.slice(0, slot), move.tabId, ...others.slice(slot)]
      continue
    }
    if (move.afterTabId === undefined || move.afterTabId === null) {
      moves.push({ ...move, tabId })
      continue
    }
    const { afterTabId, ...rest } = move
    const serverAnchor = route.serverTabId(afterTabId)
    moves.push(serverAnchor ? { ...rest, tabId, afterTabId: serverAnchor } : { ...rest, tabId })
  }
  return moves
}
