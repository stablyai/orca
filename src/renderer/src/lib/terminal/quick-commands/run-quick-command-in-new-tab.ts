import { listedModelDescribing } from '../../../../../shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { resolveWorktreeModelDiscoveryRuntime } from '@/components/native-chat/session/options/catalog/native-chat-session-option-discovery'
import {
  agentPickerListsCliModels,
  readAgentPickerCliModelCatalog
} from '@/components/agent/agent-launch-picker-cli-model-catalog'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { readQuickCommandModels } from '../../../../../shared/terminal/quick-commands/quick-command-model'
import { useAppStore } from '@/store/index'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'

import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  quickCommandOptions,
  flattenTerminalQuickCommand,
  isTerminalAgentQuickCommand,
  supportsTerminalAgentQuickCommand
} from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import type {
  TerminalAgentQuickCommand,
  TerminalQuickCommand
} from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'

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
    if (command.model) {
      void checkQuickCommandModel(command, worktreeId).then((available) => {
        if (!available) {
          toast.error(
            translate(
              'quickCommand.modelUnavailable',
              'Cannot verify model {{model}} on this host. Edit the quick command or try again.',
              { model: command.model }
            )
          )
          return
        }
        launchQuickCommandAgent(command, worktreeId, groupId, historyId)
      })
      return null
    }
    return launchQuickCommandAgent(command, worktreeId, groupId, historyId)
  }

  if (!command.command.trim()) {
    return null
  }
  const store = useAppStore.getState()
  const tab = store.createTab(worktreeId, targetGroupId, undefined, {
    quickCommandLabel: command.label,
    pendingStartup: { command: flattenTerminalQuickCommand(command).command }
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

async function checkQuickCommandModel(
  command: TerminalAgentQuickCommand,
  worktreeId: string
): Promise<boolean> {
  const runtime = resolveWorktreeModelDiscoveryRuntime(useAppStore.getState(), worktreeId)
  if (!runtime) {
    return false
  }
  const { agent, model } = command
  const models = await readQuickCommandModels((wait) =>
    agentPickerListsCliModels({ agent })
      ? readAgentPickerCliModelCatalog(agent, runtime)
      : callStructuredAgentSession(runtime.target, 'agentSession.modelCatalog', {
          agent,
          worktree: `id:${worktreeId}`,
          ...(wait ? { waitForListing: true } : {})
        })
  ).catch(() => [])
  return !!model && !!listedModelDescribing(models, undefined, model)
}

function launchQuickCommandAgent(
  command: TerminalAgentQuickCommand,
  worktreeId: string,
  groupId: string | null | undefined,
  historyId: string
) {
  const targetGroupId = groupId ?? undefined
  const result = launchAgentInNewTabWithOutcome({
    ...(command.model || command.effort ? { sessionOptions: quickCommandOptions(command) } : {}),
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

  return null
}
