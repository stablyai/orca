// Mutations on a viewed teammate's workspace route to the host's real tab list for that person
// through the same session.tabs.* and terminal.split RPCs a paired client uses, so the teammate
// sees creates, rearranges, renames, splits and opens live.
import { toast } from 'sonner'
import type { TerminalPaneSplitSource } from '../../../../shared/feature-education/feature-education-telemetry'
import type { RuntimeMobileSessionTabMove } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalPaneLayoutNode } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalLeafMoveRequest } from '../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId
} from '../../../../shared/workspace-layout/terminal-surface-id'
import type { PersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'
import { viewedTerminalHandle } from './teammate-view-mirror'
import {
  resolveTeammateHostDropTarget,
  resolveTeammateHostTabId,
  resolveTeammateRpcTarget
} from './teammate-view-rpc-target'

function readCreatedHostTabId(result: unknown): string | null {
  if (typeof result !== 'object' || result === null || !('tab' in result)) {
    return null
  }
  const tab = result.tab
  if (typeof tab !== 'object' || tab === null) {
    return null
  }
  if ('parentTabId' in tab && typeof tab.parentTabId === 'string' && tab.parentTabId.length > 0) {
    return tab.parentTabId
  }
  if ('id' in tab && typeof tab.id === 'string' && tab.id.length > 0) {
    return tab.id
  }
  return null
}

export async function createViewedTeammateTerminal(
  view: PersonWorkspaceKey,
  opts?: { targetGroupId?: string; shell?: string; split?: TabSplitTarget }
): Promise<boolean> {
  const target = resolveTeammateRpcTarget(view)
  if (!target) {
    return false
  }
  const sourceGroupId = opts?.split?.sourceGroupId ?? opts?.targetGroupId
  const hostGroupId = sourceGroupId
    ? resolveTeammateHostDropTarget(view, target.environmentId, sourceGroupId).targetHostGroupId
    : undefined
  const response = await window.api.runtime.call({
    method: 'session.tabs.createTerminal',
    params: {
      worktree: target.worktree,
      person: target.person,
      ...(hostGroupId && !opts?.split ? { targetGroupId: hostGroupId } : {}),
      ...(opts?.shell ? { shell: opts.shell } : {}),
      activate: true
    }
  })
  if (!response.ok) {
    toast.error(response.error.message)
    return false
  }
  const createdTabId = readCreatedHostTabId(response.result)
  if (opts?.split && createdTabId && hostGroupId) {
    const splitResponse = await window.api.runtime.call({
      method: 'session.tabs.move',
      params: {
        worktree: target.worktree,
        person: target.person,
        kind: 'split',
        tabId: createdTabId,
        targetGroupId: hostGroupId,
        splitDirection: opts.split.splitDirection
      }
    })
    if (!splitResponse.ok) {
      toast.error(splitResponse.error.message)
    }
  }
  return true
}

export async function openViewedTeammateFile(
  view: PersonWorkspaceKey,
  file: { relativePath: string; mode?: string; staged?: boolean; oldPath?: string },
  options?: { activate?: boolean }
): Promise<boolean> {
  const target = resolveTeammateRpcTarget(view)
  if (!target || !file.relativePath) {
    return false
  }
  const response = await window.api.runtime.call({
    method: 'session.tabs.openFile',
    params: {
      worktree: target.worktree,
      person: target.person,
      relativePath: file.relativePath,
      mode: file.mode === 'diff' ? 'diff' : 'edit',
      ...(file.staged !== undefined ? { staged: file.staged } : {}),
      ...(file.oldPath ? { oldPath: file.oldPath } : {}),
      ...(options?.activate !== undefined ? { activate: options.activate } : {})
    }
  })
  if (!response.ok) {
    toast.error(response.error.message)
    return false
  }
  return true
}

export async function moveViewedTeammateTab(
  args: RuntimeMobileSessionTabMove & { worktreeId: PersonWorkspaceKey }
): Promise<boolean> {
  const target = resolveTeammateRpcTarget(args.worktreeId)
  if (!target) {
    return false
  }
  const { targetHostGroupId, hostIndex, resolveTabId } = resolveTeammateHostDropTarget(
    args.worktreeId,
    target.environmentId,
    args.targetGroupId,
    args.tabId,
    args.kind === 'move-to-group' ? args.index : undefined
  )
  const movedHostTabId =
    args.kind === 'reorder' ? resolveTabId(args.tabId) : (resolveTabId(args.tabId) ?? args.tabId)
  if (!movedHostTabId) {
    return false
  }
  const reorderedHostTabOrder =
    args.kind === 'reorder'
      ? args.tabOrder.map(resolveTabId).filter((id): id is string => Boolean(id))
      : null
  if (reorderedHostTabOrder && !reorderedHostTabOrder.includes(movedHostTabId)) {
    return false
  }
  const base = {
    worktree: target.worktree,
    person: target.person,
    tabId: movedHostTabId,
    targetGroupId: targetHostGroupId
  }
  const params =
    args.kind === 'reorder'
      ? { ...base, kind: 'reorder' as const, tabOrder: reorderedHostTabOrder }
      : args.kind === 'split'
        ? { ...base, kind: 'split' as const, splitDirection: args.splitDirection }
        : { ...base, kind: 'move-to-group' as const, index: hostIndex }
  const response = await window.api.runtime.call({ method: 'session.tabs.move', params })
  if (!response.ok) {
    toast.error(response.error.message)
    return false
  }
  return true
}

export function setViewedTeammateTabProps(args: {
  worktreeId: PersonWorkspaceKey
  tabId: string
  color?: string | null
  isPinned?: boolean
  viewMode?: 'terminal' | 'chat'
  customTitle?: string | null
}): boolean {
  const target = resolveTeammateRpcTarget(args.worktreeId)
  if (!target) {
    return false
  }
  const hostTabId =
    resolveTeammateHostTabId(args.worktreeId, target.environmentId, args.tabId) ?? args.tabId
  void window.api.runtime
    .call({
      method: 'session.tabs.setTabProps',
      params: {
        worktree: target.worktree,
        person: target.person,
        tabId: hostTabId,
        ...(args.color !== undefined ? { color: args.color } : {}),
        ...(args.isPinned !== undefined ? { isPinned: args.isPinned } : {}),
        ...(args.viewMode !== undefined ? { viewMode: args.viewMode } : {}),
        ...(args.customTitle !== undefined ? { customTitle: args.customTitle } : {})
      }
    })
    .then((response) => {
      if (!response.ok) {
        toast.error(response.error.message)
      }
    })
  return true
}

export function splitViewedTeammateTerminal(
  view: PersonWorkspaceKey,
  ptyId: string | null,
  direction: 'vertical' | 'horizontal',
  telemetrySource?: TerminalPaneSplitSource
): boolean {
  const handle = ptyId ? viewedTerminalHandle(view, ptyId) : null
  if (!handle) {
    return true
  }
  void window.api.runtime
    .call({
      method: 'terminal.split',
      params: {
        terminal: handle,
        direction,
        ...(telemetrySource ? { telemetrySource } : {})
      }
    })
    .then((response) => {
      if (!response.ok) {
        toast.error(response.error.message)
      }
    })
  return true
}

export async function updateViewedTeammatePaneLayout(args: {
  worktreeId: PersonWorkspaceKey
  tabId: string
  root: TerminalPaneLayoutNode | null
  expandedLeafId: string | null
  chatLeafId?: string | null
  titlesByLeafId?: Record<string, string>
  renamedLeafIds?: string[]
}): Promise<boolean> {
  const target = resolveTeammateRpcTarget(args.worktreeId)
  if (!target) {
    return false
  }
  const hostTabId =
    resolveTeammateHostTabId(args.worktreeId, target.environmentId, args.tabId) ??
    (isWebTerminalSurfaceTabId(args.tabId) ? toHostSessionTabId(args.tabId) : args.tabId)
  const response = await window.api.runtime.call({
    method: 'session.tabs.updatePaneLayout',
    params: {
      worktree: target.worktree,
      person: target.person,
      tabId: hostTabId,
      root: args.root,
      expandedLeafId: args.expandedLeafId,
      ...(args.chatLeafId !== undefined ? { chatLeafId: args.chatLeafId } : {}),
      ...(args.titlesByLeafId ? { titlesByLeafId: args.titlesByLeafId } : {}),
      ...(args.renamedLeafIds ? { renamedLeafIds: args.renamedLeafIds } : {})
    }
  })
  return response.ok
}

export async function moveViewedTeammateLeafToNewTab(
  view: PersonWorkspaceKey,
  request: TerminalLeafMoveRequest,
  targetGroupId: string,
  index?: number
): Promise<'moved' | 'refused'> {
  const target = resolveTeammateRpcTarget(view)
  if (!target) {
    return 'refused'
  }
  const { targetHostGroupId, hostIndex } = resolveTeammateHostDropTarget(
    view,
    target.environmentId,
    targetGroupId,
    request.targetTabId,
    index
  )
  const response = await window.api.runtime.call({
    method: 'session.tabs.movePaneToNewTab',
    params: {
      worktree: target.worktree,
      person: target.person,
      sourceTabId: toHostSessionTabId(request.sourceTabId),
      targetTabId: toHostSessionTabId(request.targetTabId),
      leafId: request.leafId,
      targetGroupId: targetHostGroupId,
      ...(hostIndex !== undefined ? { index: hostIndex } : {})
    }
  })
  if (
    response.ok &&
    typeof response.result === 'object' &&
    response.result !== null &&
    'status' in response.result &&
    response.result.status === 'moved'
  ) {
    return 'moved'
  }
  if (!response.ok) {
    toast.error(response.error.message)
  }
  return 'refused'
}
