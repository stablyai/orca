import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'

const LOCAL_TARGET = { kind: 'local' } as const

export async function launchCustomTerminalAgentInTab(args: {
  worktreeId: string
  customAgentId: string
  groupId?: string
  prompt?: string
  presentation?: 'background' | 'focused'
}): Promise<boolean> {
  const state = useAppStore.getState()
  const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: args.worktreeId })
  if (owner.kind === 'ambiguous') {
    toast.error(
      translate(
        'settings.agents.customTerminal.ambiguousOwner',
        'Select a specific host for this workspace before launching a custom terminal agent.'
      )
    )
    return false
  }
  const environmentId = owner.environmentId
  const target = environmentId ? ({ kind: 'environment', environmentId } as const) : LOCAL_TARGET
  try {
    const reply = await callRuntimeRpc(target, 'customTerminalAgent.launch', {
      customAgentId: args.customAgentId,
      worktree: `id:${args.worktreeId}`,
      surface: 'terminal',
      ...(args.groupId ? { targetGroupId: args.groupId } : {}),
      ...(args.prompt?.trim() ? { prompt: args.prompt } : {}),
      presentation: args.presentation ?? 'focused'
    })
    if (
      environmentId === null &&
      reply.terminal.tabId &&
      (state.tabsByWorktree[args.worktreeId] ?? []).some((tab) => tab.id === reply.terminal.tabId)
    ) {
      focusTerminalTabSurface(reply.terminal.tabId)
    }
    return true
  } catch (error) {
    toast.error(
      error instanceof Error && error.message
        ? error.message
        : translate(
            'settings.agents.customTerminal.launchFailed',
            'Could not start custom terminal agent'
          )
    )
    return false
  }
}
