import { resolvePluginChatWorkspace, type PluginChatWorkspace } from './plugin-chat-workspace'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import {
  findStructuredAgentSessionTab,
  activateStructuredAgentSessionTab
} from '@/lib/agent-session/structured-agent-session-tab-activation'
import type { watchPluginChatOpen } from './plugin-chat-open-intent'
import {
  refreshPairedStructuredSessionTab,
  withStructuredSessionRestoreTimeout
} from '@/lib/agent-session/open/structured-session-restore'
import {
  legacyStructuredChatRenameOwner as recordedChatOwner,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { refreshLocalStructuredSessionWorktreeTabs } from '@/runtime/local-structured-session-tabs-sync/inventory-refresh'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { isBotGroupMemberSession } from '../../../../../shared/bots/bot-group'
import { blocksFolderWorkspaceActivation } from '../../../../../shared/folder-workspaces/folder-workspace-path-status'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { worktreeIdsEqual } from '../../../../../shared/worktree/id'
import {
  isAbortSignalReason,
  waitForPromiseWithSignal
} from '../../../../../shared/concurrency/abort-signal-reason'
import { preparePluginChatRecovery } from './plugin-chat-recovery'
import { nextPaintedFrames } from './plugin-view-panel-settle'
import type { PluginChatOpenResult } from '../../../../../shared/plugins/workers/plugin-host-api-chat-navigation'
import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'

export type ChatOpenRequest = Extract<PluginViewRequest, { kind: 'open-chat-session' }>
type FailureReason = Extract<PluginChatOpenResult, { focused: false }>['reason']
const UNAUTHORIZED = 'Orca could not authorize the chat navigation'
const AMBIGUOUS_WORKSPACE = 'Use a host-qualified workspace ID'

export function unauthorized(requestId: string): PluginViewReply {
  return {
    requestId,
    ok: false,
    code: 'chat_open_unauthorized',
    message: UNAUTHORIZED
  }
}

export function superseded(requestId: string): PluginViewReply {
  return {
    requestId,
    ok: true,
    chatOpen: { focused: false, restored: false, reason: 'superseded' }
  }
}

export function authorizePluginChatOpen(requestId: string, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  return waitForPromiseWithSignal(
    window.api.plugins.authorizeChatOpen?.(requestId) ?? Promise.resolve(false),
    signal
  )
}

export function chatIsFocused(workspace: PluginChatWorkspace, sessionId: string): boolean {
  const state = useAppStore.getState()
  const focused = selectFocusedTab(state, state.activeWorktreeId)
  return (
    state.activeView === 'terminal' &&
    state.activeWorktreeId === workspace.id &&
    state.activeWorkspaceExecutionHostId === workspace.hostId &&
    focused?.contentType === 'agent-session' &&
    focused.entityId === sessionId &&
    recordedChatOwner(state, focused) === workspace.hostId
  )
}

export async function runPluginChatOpen(
  request: ChatOpenRequest,
  callerSignal: AbortSignal,
  workspace: PluginChatWorkspace | 'ambiguous' | null,
  intent?: ReturnType<typeof watchPluginChatOpen>
): Promise<PluginViewReply> {
  const { requestId, workspaceId, orcaSessionId, restore } = request
  const success = (chatOpen: PluginChatOpenResult): PluginViewReply => ({
    requestId,
    ok: true,
    chatOpen
  })
  const refused = (reason: FailureReason): PluginViewReply =>
    success({ focused: false, restored: false, reason })
  if (callerSignal.aborted) {
    return unauthorized(requestId)
  }
  const initial = useAppStore.getState()
  if (workspace === 'ambiguous') {
    return {
      requestId,
      ok: false,
      code: 'ambiguous_workspace',
      message: AMBIGUOUS_WORKSPACE
    }
  }
  if (!workspace || !intent) {
    return refused('workspace-missing')
  }
  const target = structuredAgentSessionTargetForHost(workspace.hostId)
  if (!target || isBotGroupMemberSession(orcaSessionId)) {
    return refused('unsupported')
  }
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const workspaceScope = parseWorkspaceKey(workspace.id)
  const isBlocked = (state: AppState) =>
    workspaceScope?.type === 'folder' &&
    blocksFolderWorkspaceActivation(
      state.getFreshFolderWorkspacePathStatus(
        { scope: 'folder-workspace', folderWorkspaceId: workspaceScope.folderWorkspaceId },
        { runtimeEnvironmentId: environmentId }
      )
    )
  if (isBlocked(initial)) {
    return refused('workspace-missing')
  }

  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), 10_000)
  const signal = AbortSignal.any([callerSignal, timeout.signal, intent.signal])
  const findTab = () =>
    findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
      workspaceId: workspace.id,
      sessionId: orcaSessionId,
      target,
      exactOwner: true
    })
  const refresh = () =>
    target.kind === 'environment'
      ? refreshPairedStructuredSessionTab(target.environmentId, workspace.id, orcaSessionId, {
          signal,
          wake: false
        })
      : withStructuredSessionRestoreTimeout(
          refreshLocalStructuredSessionWorktreeTabs(workspace.id, { signal }),
          { signal }
        )
  const workspaceStillMatches = () => {
    const state = useAppStore.getState()
    const now = resolvePluginChatWorkspace(state, workspaceId)
    return (
      now &&
      now !== 'ambiguous' &&
      now.id === workspace.id &&
      now.hostId === workspace.hostId &&
      !isBlocked(state)
    )
  }
  try {
    let restored = false
    if (!findTab()) {
      await refresh()
    }
    if (!findTab()) {
      if (!restore) {
        return refused('not-open')
      }
      const recovery = await preparePluginChatRecovery(request, workspace.id, target, signal)
      if (!recovery) {
        return refused('unsupported')
      }
      const allowed = await authorizePluginChatOpen(requestId, signal)
      signal.throwIfAborted()
      if (!allowed) {
        return unauthorized(requestId)
      }
      if (!workspaceStillMatches()) {
        return refused('workspace-missing')
      }
      if (!findTab()) {
        const checked = await recovery.check()
        signal.throwIfAborted()
        if (!checked.ok) {
          return refused(checked.chatUnavailable ?? 'host-unreachable')
        }
        const allowed = await authorizePluginChatOpen(requestId, signal)
        signal.throwIfAborted()
        if (!allowed) {
          return unauthorized(requestId)
        }
        if (!workspaceStillMatches()) {
          return refused('workspace-missing')
        }
        if (!findTab()) {
          const revealed = await recovery.reveal()
          signal.throwIfAborted()
          if (!revealed.ok) {
            return refused(
              revealed.chatUnavailable ??
                (revealed.refusal?.code === 'agent_session_workspace_removed'
                  ? 'workspace-missing'
                  : 'host-unreachable')
            )
          }
          if (
            revealed.sessionId !== orcaSessionId ||
            !worktreeIdsEqual(revealed.workspaceId, workspace.id)
          ) {
            return refused('not-found')
          }
          restored = true
          if (!findTab()) {
            await refresh()
          }
        }
      }
    }
    const allowed = await authorizePluginChatOpen(requestId, signal)
    signal.throwIfAborted()
    if (!allowed) {
      return unauthorized(requestId)
    }
    if (!workspaceStillMatches()) {
      return refused('workspace-missing')
    }
    const tab = findTab()
    if (!tab) {
      return refused('host-unreachable')
    }
    const opened = intent.navigate(() => {
      const outcome = activateAndRevealWorkspaceWithOutcome(workspace.id, {
        executionHostId: workspace.hostId,
        runtimeEnvironmentId: environmentId,
        providesInitialSurface: true,
        withoutAgentWake: true
      })
      if (!('opened' in outcome)) {
        return false
      }
      activateStructuredAgentSessionTab({
        worktreeId: workspace.id,
        tabId: tab.id,
        target,
        flashPane: true,
        callerOnly: environmentId !== null
      })
      return true
    })
    if (!opened) {
      return refused('workspace-missing')
    }
    const stopWatchingAfterFocus = useAppStore.subscribe(() => {
      if (!chatIsFocused(workspace, orcaSessionId)) {
        intent.cancel()
      }
    })
    try {
      const selector = `[data-native-chat-tab-id="${CSS.escape(tab.id)}"]`
      while (chatIsFocused(workspace, orcaSessionId)) {
        try {
          await waitForPromiseWithSignal(nextPaintedFrames(), signal)
        } catch (error) {
          if (!timeout.signal.aborted || !isAbortSignalReason(signal, error)) {
            throw error
          }
        }
        callerSignal.throwIfAborted()
        intent.signal.throwIfAborted()
        // The chat can already be visible when the deadline interrupts the paint wait.
        if (
          chatIsFocused(workspace, orcaSessionId) &&
          document.querySelector(selector)?.checkVisibility()
        ) {
          return success({ focused: true, restored })
        }
        timeout.signal.throwIfAborted()
      }
      return refused('superseded')
    } finally {
      stopWatchingAfterFocus()
    }
  } catch (error) {
    if (callerSignal.aborted) {
      return unauthorized(requestId)
    }
    if (intent.signal.aborted) {
      return refused('superseded')
    }
    if (
      isRuntimeCompatBlockError(error) ||
      (error instanceof RuntimeRpcCallError &&
        ['method_not_found', 'forbidden', 'invalid_params'].includes(error.code))
    ) {
      return refused('unsupported')
    }
    return refused('host-unreachable')
  } finally {
    clearTimeout(timer)
  }
}
