import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../workspace/ownership/worktree-runtime-owner'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { useAppStore } from '@/store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  executionHostIdForStructuredTarget,
  structuredAgentSessionOwnerForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '@/runtime/teammate-view/teammate-view-owner-name'

function tabMatchesStructuredTarget(
  candidate: Tab,
  workspaceId: string,
  target: RuntimeClientTarget | undefined
): boolean {
  if (!target) {
    return true
  }
  const ownerHost = structuredAgentSessionOwnerForTab(useAppStore.getState(), candidate)
  if (ownerHost === executionHostIdForStructuredTarget(target)) {
    return true
  }
  return (
    isPersonWorkspaceKey(workspaceId) &&
    target.kind === 'environment' &&
    target.environmentId === teammateViewOwner(workspaceId) &&
    ownerHost === LOCAL_EXECUTION_HOST_ID
  )
}

export function findStructuredAgentSessionTab(
  unifiedTabsByWorktree: Readonly<Record<string, readonly Tab[]>>,
  args: { workspaceId: string; sessionId: string; target?: RuntimeClientTarget }
): Tab | null {
  return (
    unifiedTabsByWorktree[args.workspaceId]?.find(
      (candidate) =>
        candidate.worktreeId === args.workspaceId &&
        candidate.contentType === 'agent-session' &&
        candidate.entityId === args.sessionId &&
        tabMatchesStructuredTarget(candidate, args.workspaceId, args.target)
    ) ?? null
  )
}

export function activateStructuredAgentSessionTab(args: {
  worktreeId: string
  tabId: string
  target?: RuntimeClientTarget
  notifyOwner?: boolean
}): boolean {
  const state = useAppStore.getState()
  const tab = (state.unifiedTabsByWorktree[args.worktreeId] ?? []).find(
    (candidate) =>
      candidate.id === args.tabId &&
      candidate.contentType === 'agent-session' &&
      tabMatchesStructuredTarget(candidate, args.worktreeId, args.target)
  )
  if (!tab) {
    return false
  }
  state.focusGroup(args.worktreeId, tab.groupId)
  state.activateTab(tab.id, { worktreeId: args.worktreeId })
  state.setActiveTabType('agent-session', args.worktreeId)
  requestNativeChatComposerFocus(tab.id)
  if (args.notifyOwner !== false) {
    activateStructuredAgentSessionTabOnOwner(
      args.worktreeId,
      tab.entityId,
      args.target,
      isPersonWorkspaceKey(args.worktreeId) ? { callerOnly: true } : undefined
    )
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
  notifyOwner?: boolean
}): boolean {
  const tab = findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
    workspaceId: args.worktreeId,
    sessionId: args.sessionId,
    target: args.target
  })
  return tab
    ? activateStructuredAgentSessionTab({
        worktreeId: args.worktreeId,
        tabId: tab.id,
        target: args.target,
        notifyOwner: args.notifyOwner
      })
    : false
}
