import { useAppStore } from '@/store/index'
import {
  readRuntimeHostStatusEntry,
  readRuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveWorktreeExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'

import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  isTerminalAgentQuickCommand,
  supportsTerminalAgentQuickCommand
} from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { TERMINAL_QUICK_COMMAND_MULTILINE_RUNTIME_CAPABILITY } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-capabilities'
import { multilineStartupCommandForHost } from '../../../../../shared/shell/launch/startup-command-submission'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'

export type RunQuickCommandInNewTabArgs = {
  command: TerminalQuickCommand
  worktreeId: string
  historyId?: string
  /** Tab group the user clicked from. Keeps the spawned terminal in the
   *  pane the user initiated from when available. */
  groupId?: string | null
}

function resolveQuickCommandGroupId(
  worktreeId: string,
  tabId: string,
  fallbackGroupId: string | null | undefined
): string | null {
  const state = useAppStore.getState()
  return (
    state.unifiedTabsByWorktree[worktreeId]?.find(
      (tab) => tab.entityId === tabId && tab.contentType === 'terminal'
    )?.groupId ??
    fallbackGroupId ??
    state.activeGroupIdByWorktree[worktreeId] ??
    null
  )
}

function resolveQuickCommandLaunchGroupId(
  worktreeId: string,
  requestedGroupId: string | null | undefined
): string | null {
  return requestedGroupId ?? useAppStore.getState().activeGroupIdByWorktree[worktreeId] ?? null
}

/** The OS of the machine that spawns the terminal (a WSL workspace still spawns on Windows), or undefined unless it keeps a command's lines together. */
function multilineTerminalHostPlatform(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string
): NodeJS.Platform | undefined {
  const fact = resolveWorktreeExecutionHostPlatform(state, readRuntimeStatuses(), worktreeId, null)
  if (fact.kind !== 'known') {
    return undefined
  }
  if (fact.hostKind === 'local') {
    return CLIENT_PLATFORM
  }
  const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  const status = runtimeEnvironmentId
    ? lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(runtimeEnvironmentId))
    : null
  return status?.capabilities?.includes(TERMINAL_QUICK_COMMAND_MULTILINE_RUNTIME_CAPABILITY)
    ? fact.platform
    : undefined
}

/** Queue terminal commands until shell readiness and always append Enter (run differs from right-click Insert). Agent prompts use their launch path; OpenCode2 submits after TUI readiness because --prompt can remain unsent. */
export function runQuickCommandInNewTab({
  command,
  worktreeId,
  groupId,
  historyId = command.id
}: RunQuickCommandInNewTabArgs): { tabId: string } | null {
  const targetGroupId = groupId ?? undefined
  if (isTerminalAgentQuickCommand(command)) {
    if (!command.prompt.trim() || !supportsTerminalAgentQuickCommand(command.agent)) {
      return null
    }
    const result = launchAgentInNewTabWithOutcome({
      requestId: createNonSecureContextUuid(),
      agent: command.agent,
      prompt: command.prompt,
      worktreeId,
      groupId: targetGroupId,
      ...(command.agent === 'opencode' || command.agent === 'opencode2'
        ? { promptDelivery: 'submit-after-ready' as const }
        : {}),
      launchSource: 'quick_command',
      quickCommandLabel: command.label
    })
    if (!result || 'refused' in result) {
      return null
    }
    if (result?.surface.kind === 'local-terminal') {
      const launchedGroupId = resolveQuickCommandGroupId(worktreeId, result.surface.tabId, groupId)
      if (launchedGroupId) {
        useAppStore.getState().setRecentQuickCommandForGroup(launchedGroupId, historyId)
      }
      return { tabId: result.surface.tabId }
    }
    if (result?.surface.kind === 'host-published') {
      const launchedGroupId = resolveQuickCommandLaunchGroupId(worktreeId, groupId)
      if (launchedGroupId) {
        useAppStore.getState().setRecentQuickCommandForGroup(launchedGroupId, historyId)
      }
    }
    if (result) {
      return null
    }
    return null
  }

  // Reject whitespace-only input before spawning an unexplained empty terminal.
  if (!command.command.trim()) {
    return null
  }
  const store = useAppStore.getState()
  const startupCommand = multilineStartupCommandForHost(
    command.command,
    multilineTerminalHostPlatform(store, worktreeId)
  )
  const tab = store.createTab(worktreeId, targetGroupId, undefined, {
    quickCommandLabel: command.label,
    pendingStartup: {
      command: startupCommand,
      ...(startupCommand.includes('\n') ? { startupCommandDelivery: 'shell-ready' as const } : {})
    }
  })

  // Switch to terminal view like the + button; otherwise an editor keeps the new tab invisible.
  store.setActiveTabType('terminal', worktreeId)

  // Persist appended order or reconciliation’s terminals-first fallback moves the new tab to index zero.
  persistAgentLaunchTabOrder(worktreeId, tab.id)

  const launchedGroupId = resolveQuickCommandGroupId(worktreeId, tab.id, groupId)
  if (launchedGroupId) {
    useAppStore.getState().setRecentQuickCommandForGroup(launchedGroupId, historyId)
  }

  return { tabId: tab.id }
}
