import { useMemo } from 'react'
import { useTerminalQuickCommandHosts } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { useVisibleTerminalQuickCommandHosts } from '@/lib/terminal/quick-commands/use-visible-terminal-quick-command-hosts'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { pinnedNativeChatPrompts } from '#shared/native-chat/settings/native-chat-pinned-prompts'
import type { TerminalAgentQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'

const NO_PINS: never[] = []

/** The saved prompts pinned above this chat's message box, in pin order. */
export function useNativeChatPinnedPrompts(
  agent: AgentType,
  worktreeId: string
): TerminalAgentQuickCommand[] {
  const pins = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatPinnedPrompts ?? NO_PINS
  )
  // Every retained chat mounts this, so a person with no pins loads no host's commands.
  const { hosts, executionHostId } = useTerminalQuickCommandHosts(worktreeId, pins.length > 0)
  const repoId =
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ? null : getRepoIdFromWorktreeId(worktreeId)
  const visible = useVisibleTerminalQuickCommandHosts(hosts, executionHostId, repoId)
  return useMemo(
    () =>
      pinnedNativeChatPrompts(
        pins,
        visible.map(({ hostId, globalCommands, repoCommands }) => ({
          hostId,
          commands: [...repoCommands, ...globalCommands]
        })),
        agent
      ),
    [agent, pins, visible]
  )
}
