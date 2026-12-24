import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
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
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  structuredChatTabActivationParams,
  type StructuredChatTabActivationOptions
} from './structured-agent-session-host-navigation'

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
  sessionId?: string
  target?: RuntimeClientTarget
  /** Rim-flash the chat's pane, as locating a terminal pane flashes it. */
  flashPane?: boolean
  waitForOwner?: (activation: Promise<void>) => void
}): boolean {
  const state = useAppStore.getState()
  const tab = (state.unifiedTabsByWorktree[args.worktreeId] ?? []).find(
    (candidate) =>
      candidate.id === args.tabId &&
      (!args.sessionId || candidate.entityId === args.sessionId) &&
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
  const activation = activateStructuredAgentSessionTabOnOwner(
    args.worktreeId,
    tab.entityId,
    args.target,
    {
      shownHere: true
    }
  )
  if (args.waitForOwner) {
    args.waitForOwner(activation)
  } else {
    void activation.catch(() => undefined)
  }
  if (args.flashPane) {
    flashChatPaneRim(tab.id)
  }
  return true
}

/** The chat's host keeps this client's tab selection; every local activation must reach it.
 *  `shownHere`: this window already activated the tab. */
export function activateStructuredAgentSessionTabOnOwner(
  worktreeId: string,
  sessionId: string,
  target?: RuntimeClientTarget,
  options?: StructuredChatTabActivationOptions
): Promise<void> {
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), worktreeId)
  const owner = target ?? runtimeTargetForOwnerEnvironment(environmentId)
  return callRuntimeRpc(
    owner,
    'session.tabs.activate',
    structuredChatTabActivationParams(
      toRuntimeWorktreeSelector(worktreeId),
      sessionId,
      owner,
      options
    )
  ).then(() => undefined)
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

// RPC 的创建回执可能先于窗口布局到达，只等待同一宿主和会话的标签。
export function waitForThreadTab(workspaceId: string, sessionId: string) {
  const find = () =>
    findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
      workspaceId,
      sessionId,
      target: { kind: 'local' }
    })
  const tab = find()
  if (tab) {
    return Promise.resolve(tab)
  }
  return new Promise<ReturnType<typeof find>>((resolve) => {
    const cleanup = () => {
      clearTimeout(timer)
      unsubscribe()
      resolve(find())
    }
    const timer = setTimeout(cleanup, 5000)
    const unsubscribe = subscribeAppStoreKeys(['unifiedTabsByWorktree'], () => {
      if (find()) {
        cleanup()
      }
    })
  })
}
