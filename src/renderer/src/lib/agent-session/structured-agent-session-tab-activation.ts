import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../workspace/ownership/worktree-runtime-owner'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { flashChatPaneRim } from '@/components/terminal-pane/input/focus/focused-pane-rim-flash'
import { useAppStore } from '@/store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  executionHostIdForStructuredTarget,
  structuredAgentSessionOwnerForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { resolveLocalStructuredSessionCatalogWorktreeId } from '@/runtime/local-structured-session-tabs-sync/local-structured-session-worktree-alias'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

function findStructuredAgentSessionTabInWorkspace(
  unifiedTabsByWorktree: Readonly<Record<string, readonly Tab[]>>,
  workspaceId: string,
  sessionId: string,
  target?: RuntimeClientTarget
): Tab | null {
  return (
    unifiedTabsByWorktree[workspaceId]?.find(
      (candidate) =>
        candidate.worktreeId === workspaceId &&
        candidate.contentType === 'agent-session' &&
        candidate.entityId === sessionId &&
        (!target ||
          structuredAgentSessionOwnerForTab(useAppStore.getState(), candidate) ===
            executionHostIdForStructuredTarget(target))
    ) ?? null
  )
}

export function findStructuredAgentSessionTab(
  unifiedTabsByWorktree: Readonly<Record<string, readonly Tab[]>>,
  args: { workspaceId: string; sessionId: string; target?: RuntimeClientTarget }
): Tab | null {
  const exact = findStructuredAgentSessionTabInWorkspace(
    unifiedTabsByWorktree,
    args.workspaceId,
    args.sessionId,
    args.target
  )
  if (exact || (args.target && args.target.kind !== 'local')) {
    return exact
  }
  const canonical = resolveLocalStructuredSessionCatalogWorktreeId(
    useAppStore.getState(),
    args.workspaceId
  )
  return canonical !== args.workspaceId
    ? findStructuredAgentSessionTabInWorkspace(
        unifiedTabsByWorktree,
        canonical,
        args.sessionId,
        args.target
      )
    : null
}

export function activateStructuredAgentSessionTab(args: {
  worktreeId: string
  rpcWorktreeId?: string
  tabId: string
  target?: RuntimeClientTarget
  /** Rim-flash the chat's pane, as locating a terminal pane flashes it. */
  flashPane?: boolean
}): boolean {
  const state = useAppStore.getState()
  const tab = (state.unifiedTabsByWorktree[args.worktreeId] ?? []).find(
    (candidate) =>
      candidate.id === args.tabId &&
      candidate.contentType === 'agent-session' &&
      (!args.target ||
        structuredAgentSessionOwnerForTab(state, candidate) ===
          executionHostIdForStructuredTarget(args.target))
  )
  if (!tab) {
    return false
  }
  state.focusGroup(args.worktreeId, tab.groupId)
  state.activateTab(tab.id, { worktreeId: args.worktreeId })
  state.setActiveTabType('agent-session', args.worktreeId)
  requestNativeChatComposerFocus(tab.id)
  activateStructuredAgentSessionTabOnOwner(
    args.rpcWorktreeId ?? args.worktreeId,
    tab.entityId,
    args.target
  )
  if (args.flashPane) {
    flashChatPaneRim(tab.id)
  }
  return true
}

/** The chat's host keeps this client's tab selection; every local activation must reach it. */
export function activateStructuredAgentSessionTabOnOwner(
  worktreeId: string,
  sessionId: string,
  target?: RuntimeClientTarget,
  options?: { callerOnly?: boolean }
): void {
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), worktreeId)
  void callRuntimeRpc(
    target ?? runtimeTargetForOwnerEnvironment(environmentId),
    'session.tabs.activate',
    {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      tabId: `agent-session:${sessionId}`,
      // Why both: navigation scopes new hosts to this client; notifyClients:false protects old hosts.
      ...(options?.callerOnly ? { notifyClients: false, navigation: 'caller' as const } : {})
    }
  )
}

export function activateStructuredAgentSessionById(args: {
  worktreeId: string
  sessionId: string
  target?: RuntimeClientTarget
}): boolean {
  const tab = findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
    workspaceId: args.worktreeId,
    sessionId: args.sessionId,
    target: args.target
  })
  return tab
    ? activateStructuredAgentSessionTab({
        worktreeId: tab.worktreeId,
        rpcWorktreeId: args.worktreeId,
        tabId: tab.id,
        target: args.target
      })
    : false
}
