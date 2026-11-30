// Shared host-target and ID resolution for mutations targeting a viewed teammate's workspace.
import { useAppStore } from '@/store/index'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId
} from '../../../../shared/workspace-layout/terminal-surface-id'
import {
  homeOfPersonWorkspace,
  parsePersonWorkspaceKey,
  type PersonWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { toRuntimeWorktreeSelector } from '../rpc/targets/runtime-worktree-selector'
import {
  resolveHostSessionGroupIdForWebSessionTab,
  resolveHostSessionTabIdForWebSessionTab
} from '../web-session-tabs-sync/identity/tracking-mappings'
import { teammateViewOwner } from './teammate-view-owner-name'

export type TeammateRpcTarget = {
  worktree: ReturnType<typeof toRuntimeWorktreeSelector>
  person: { accountId: string }
  environmentId: string
}

export function resolveTeammateRpcTarget(view: PersonWorkspaceKey): TeammateRpcTarget | null {
  const ref = parsePersonWorkspaceKey(view)
  const home = homeOfPersonWorkspace(view)
  if (!ref || !home) {
    return null
  }
  return {
    worktree: toRuntimeWorktreeSelector(home),
    person: { accountId: ref.accountId },
    environmentId: teammateViewOwner(view)
  }
}

export function resolveTeammateHostTabId(
  view: PersonWorkspaceKey,
  environmentId: string,
  tabId: string
): string | null {
  return (
    resolveHostSessionTabIdForWebSessionTab(useAppStore.getState(), {
      environmentId,
      worktreeId: view,
      tabId
    }) ?? (isWebTerminalSurfaceTabId(tabId) ? toHostSessionTabId(tabId) : null)
  )
}

export function resolveTeammateHostDropTarget(
  view: PersonWorkspaceKey,
  environmentId: string,
  targetGroupId: string,
  movingTabId?: string,
  index?: number
): {
  targetHostGroupId: string
  hostIndex: number | undefined
  resolveTabId: (tabId: string) => string | null
} {
  const groups = useAppStore.getState().groupsByWorktree?.[view] ?? []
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
    resolveTeammateHostTabId(view, environmentId, tabId)
  const hostIndex =
    typeof index === 'number'
      ? (targetGroup?.tabOrder
          .slice(0, index)
          .map(resolveTabId)
          .filter((id): id is string => Boolean(id)).length ?? index)
      : index
  return { targetHostGroupId, hostIndex, resolveTabId }
}
