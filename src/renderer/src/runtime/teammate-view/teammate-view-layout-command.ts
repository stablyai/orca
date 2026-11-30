// Store-free translator for main-owned layout commands on a viewed teammate workspace K: maps
// desktop mirror IDs to K's host tab/group IDs so local main's `layout.apply` mutates K directly.
import type { PersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import type { SplitRatioIntent } from '../../../../shared/workspace-layout/tab-groups/split-ratio-intents'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '../../../../shared/workspace-layout/terminal-surface-id'
import type { WindowLayoutCommand } from '../workspace-layout/commands/layout-apply-send'
import type { ServerMoveDrawnTabs } from '../workspace-layout/server/server-layout-apply'
import {
  hostSessionTabIdsByLocalTabForWorktree,
  resolveHostSessionGroupIdForWebSessionTab,
  resolveLocalTabIdForHostSessionTab
} from '../web-session-tabs-sync/identity/tracking-mappings'
import { teammateViewOwner } from './teammate-view-owner-name'

type MoveTabCommand = Extract<WindowLayoutCommand, { type: 'moveTab' }>

function resolveHostTabId(
  view: PersonWorkspaceKey,
  environmentId: string,
  tabId: string
): string | null {
  return (
    hostSessionTabIdsByLocalTabForWorktree(environmentId, view).get(tabId) ??
    (isWebTerminalSurfaceTabId(tabId) ? toHostSessionTabId(tabId) : null)
  )
}

function resolveHostDropTarget(
  view: PersonWorkspaceKey,
  environmentId: string,
  drawn: ServerMoveDrawnTabs,
  targetGroupId: string,
  movingTabId?: string,
  index?: number
): {
  targetHostGroupId: string
  hostIndex: number | undefined
  resolveTabId: (tabId: string) => string | null
} {
  const groups = drawn.groupsByWorktree?.[view] ?? []
  const targetGroup = groups.find((group) => group.id === targetGroupId)
  const recordedHostGroupId = (tabId: string): string | null =>
    resolveHostSessionGroupIdForWebSessionTab({ environmentId, worktreeId: view, tabId })
  const outsideHostGroups = new Set(
    groups
      .filter((group) => group.id !== targetGroupId)
      .flatMap((group) => group.tabOrder)
      .filter((tabId) => tabId !== movingTabId)
      .map(recordedHostGroupId)
  )
  const targetHostGroupId =
    (targetGroup?.tabOrder ?? [])
      .filter((tabId) => tabId !== movingTabId)
      .map(recordedHostGroupId)
      .find((groupId) => groupId !== null && !outsideHostGroups.has(groupId)) ?? targetGroupId
  const resolveTabId = (tabId: string): string | null =>
    resolveHostTabId(view, environmentId, tabId)
  const hostIndex =
    typeof index === 'number'
      ? (targetGroup?.tabOrder
          .slice(0, index)
          .map(resolveTabId)
          .filter((id): id is string => Boolean(id)).length ?? index)
      : index
  return { targetHostGroupId, hostIndex, resolveTabId }
}

function drawnGroupOrder(
  drawn: ServerMoveDrawnTabs,
  view: PersonWorkspaceKey,
  groupId: string
): string[] | undefined {
  const order = drawn.groupsByWorktree?.[view]?.find((group) => group.id === groupId)?.tabOrder
  const rows = drawn.unifiedTabsByWorktree?.[view]
  if (!order || !rows) {
    return undefined
  }
  const ids = new Set(rows.map((tab) => tab.id))
  return order.filter((id) => ids.has(id))
}

function translateMoveTab(
  view: PersonWorkspaceKey,
  envId: string,
  command: MoveTabCommand,
  drawn: ServerMoveDrawnTabs
): MoveTabCommand | null {
  const hostTabId = resolveHostTabId(view, envId, command.tabId)
  if (!hostTabId) {
    return null
  }
  const { targetHostGroupId, resolveTabId } = resolveHostDropTarget(
    view,
    envId,
    drawn,
    command.toGroupId,
    command.tabId
  )
  const desktopOrder = drawnGroupOrder(drawn, view, command.toGroupId)
  if (desktopOrder) {
    const others = desktopOrder.filter((id) => id !== command.tabId)
    const after = command.afterTabId ? others.indexOf(command.afterTabId) : -1
    const slot =
      command.afterTabId === null
        ? 0
        : after !== -1
          ? after + 1
          : Math.min(Math.max(command.index, 0), others.length)
    const hostBefore = others.slice(0, slot).flatMap((id) => resolveTabId(id) ?? [])
    return {
      ...command,
      tabId: hostTabId,
      toGroupId: targetHostGroupId,
      index: hostBefore.length,
      afterTabId: hostBefore.at(-1) ?? null
    }
  }
  const { afterTabId, ...rest } = command
  const hostAnchor = afterTabId ? resolveTabId(afterTabId) : afterTabId
  return {
    ...rest,
    tabId: hostTabId,
    toGroupId: targetHostGroupId,
    ...(hostAnchor !== undefined ? { afterTabId: hostAnchor } : {})
  }
}

function translateGroupRatio(
  view: PersonWorkspaceKey,
  envId: string,
  drawn: ServerMoveDrawnTabs,
  intent: SplitRatioIntent
): SplitRatioIntent {
  if (!intent.split) {
    return intent
  }
  return {
    ...intent,
    split: {
      ...intent.split,
      first: resolveHostDropTarget(view, envId, drawn, intent.split.first).targetHostGroupId,
      second: resolveHostDropTarget(view, envId, drawn, intent.split.second).targetHostGroupId
    }
  }
}

/**
 * Translates a main-owned layout command targeting a viewed teammate workspace K from desktop IDs
 * to K's host IDs. Returns null for commands that must stay on dedicated RPCs (creates, closes,
 * pane splits, lifecycle sleep/wake/start) or when a tab has no host mapping.
 */
export function translateTeammateLayoutCommand(
  view: PersonWorkspaceKey,
  command: WindowLayoutCommand,
  drawn: ServerMoveDrawnTabs = {}
): WindowLayoutCommand | null {
  const envId = teammateViewOwner(view)
  switch (command.type) {
    case 'moveTab':
      return translateMoveTab(view, envId, command, drawn)
    case 'splitGroup': {
      const hostTabId = resolveHostTabId(view, envId, command.tabId)
      if (!hostTabId) {
        return null
      }
      const { targetHostGroupId } = resolveHostDropTarget(
        view,
        envId,
        drawn,
        command.besideGroupId,
        command.tabId
      )
      return { ...command, tabId: hostTabId, besideGroupId: targetHostGroupId }
    }
    case 'setGroupRatios':
      return {
        ...command,
        ratios: command.ratios.map((intent) => translateGroupRatio(view, envId, drawn, intent))
      }
    case 'setTabProps': {
      if (command.clearLaunchAgent) {
        return null
      }
      const hostTabId = resolveHostTabId(view, envId, command.tabId)
      return hostTabId ? { ...command, tabId: hostTabId } : null
    }
    case 'renameTab':
    case 'renamePane':
    case 'setPaneRatios':
    case 'equalizePanes':
    case 'movePane':
    case 'setChatPane': {
      const hostTabId = resolveHostTabId(view, envId, command.tabId)
      return hostTabId ? { ...command, tabId: hostTabId } : null
    }
    case 'movePaneToNewTab': {
      const hostTabId = resolveHostTabId(view, envId, command.tabId)
      if (!hostTabId) {
        return null
      }
      const { targetHostGroupId, hostIndex } = resolveHostDropTarget(
        view,
        envId,
        drawn,
        command.groupId,
        undefined,
        command.index
      )
      return {
        ...command,
        tabId: hostTabId,
        groupId: targetHostGroupId,
        ...(hostIndex !== undefined ? { index: hostIndex } : {}),
        windowDetach: { ...command.windowDetach, ptyId: null }
      }
    }
    default:
      return null
  }
}

/** Maps a host tab ID returned by `layout.apply` on K back into K's mirrored desktop tab ID. */
export function teammateDesktopTabIdFromLayoutResult(
  view: PersonWorkspaceKey,
  hostTabId: string
): string {
  return (
    resolveLocalTabIdForHostSessionTab({
      environmentId: teammateViewOwner(view),
      worktreeId: view,
      hostTabId
    }) ?? (isWebTerminalSurfaceTabId(hostTabId) ? hostTabId : toWebTerminalSurfaceTabId(hostTabId))
  )
}
