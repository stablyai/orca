import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../workspace/ownership/worktree-runtime-owner'
import {
  captureNativeChatComposerFocusIntent,
  requestNativeChatComposerFocus
} from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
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
        (!args.target ||
          structuredAgentSessionOwnerForTab(useAppStore.getState(), candidate) ===
            executionHostIdForStructuredTarget(args.target))
    ) ?? null
  )
}

export function activateStructuredAgentSessionTab(args: {
  worktreeId: string
  tabId: string
  target?: RuntimeClientTarget
  signal?: AbortSignal
  composerSignal?: AbortSignal
  deferComposerFocus?: boolean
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
  const { signal } = args
  if (!signal?.aborted) {
    state.focusGroup(args.worktreeId, tab.groupId)
  }
  if (!signal?.aborted) {
    state.activateTab(tab.id, { worktreeId: args.worktreeId })
  }
  if (!signal?.aborted) {
    state.setActiveTabType('agent-session', args.worktreeId)
  }
  if (!signal?.aborted && !args.deferComposerFocus) {
    if (signal) {
      captureNativeChatComposerFocusIntent(args.composerSignal ?? signal).request(tab.id)
    } else {
      requestNativeChatComposerFocus(tab.id)
    }
  }
  if (!signal?.aborted) {
    activateStructuredAgentSessionTabOnOwner(args.worktreeId, tab.entityId, args.target)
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
        worktreeId: args.worktreeId,
        tabId: tab.id,
        target: args.target
      })
    : false
}
