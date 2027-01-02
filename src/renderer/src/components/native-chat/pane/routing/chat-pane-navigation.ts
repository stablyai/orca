import { isBotHomeTab } from '#shared/bots/chats/bot-home-tab'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { readHomeBotLookup } from '@/lib/workspace/tabs/order/bot-home-tab-order'
import type { GroupSide } from '#shared/workspace-layout/workspace-layout-command-types'
import { useAppStore } from '@/store'
import { getAdjacentPaneFocus } from '@/components/tab-group/focus-adjacent-pane'
import { isTabUnplacedByServerFrames } from '@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs'
import {
  applyTabDropAsToday,
  dropTabThroughLayoutOwner
} from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { resolveTabGroupEdgesById } from '@/components/tab-group/panel/tab-group-frame'
import { toggleWorkspacePaneExpansion } from '@/components/tab-group/expanded-tab-group'

export type ChatPaneCommand = 'expand' | 'previous' | 'next' | 'moveEarlier' | 'moveLater'

// Cross the nearest divider in layout order and land on the adjoining end of its other branch.
export function chatPaneNeighbor(layout: TabGroupLayoutNode, groupId: string, forward: boolean) {
  let node = layout
  let neighbor
  while (node.type === 'split') {
    const first = resolveTabGroupEdgesById(node.first).has(groupId)
    if (first === forward) {
      let target = first ? node.second : node.first
      while (target.type === 'split') {
        target = forward ? target.first : target.second
      }
      const sides: Record<typeof node.direction, GroupSide> = {
        horizontal: forward ? 'right' : 'left',
        vertical: forward ? 'down' : 'up'
      }
      neighbor = { groupId: target.groupId, direction: sides[node.direction] }
    }
    node = first ? node.first : node.second
  }
  return node.groupId === groupId ? neighbor : undefined
}

export function runChatPaneCommand(
  worktreeId: string,
  groupId: string,
  tabId: string,
  command: ChatPaneCommand
): boolean {
  const state = useAppStore.getState()
  const layout = state.layoutByWorktree[worktreeId]
  const groups = state.groupsByWorktree[worktreeId]
  if (
    layout?.type !== 'split' ||
    !groups?.some((group) => group.id === groupId && group.activeTabId === tabId)
  ) {
    return false
  }
  if (command === 'expand') {
    return toggleWorkspacePaneExpansion(worktreeId, tabId)
  }
  if (command === 'previous' || command === 'next') {
    const focus = getAdjacentPaneFocus(worktreeId, { groupId }, command)
    focus?.()
    return Boolean(focus)
  }
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
    (entry) => entry.id === tabId && entry.groupId === groupId
  )
  const neighbor = chatPaneNeighbor(layout, groupId, command === 'moveLater')
  if (
    !neighbor ||
    !tab ||
    isBotHomeTab(tab, readHomeBotLookup(worktreeId)?.(tab.executionHostId) ?? null) ||
    isTabUnplacedByServerFrames(worktreeId, tabId)
  ) {
    return false
  }
  const drop = { kind: 'split' as const, tabId, ...neighbor }
  return dropTabThroughLayoutOwner(worktreeId, drop) || applyTabDropAsToday(worktreeId, drop)
}
