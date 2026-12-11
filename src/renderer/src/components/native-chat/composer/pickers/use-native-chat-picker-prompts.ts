import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { useTerminalQuickCommandHosts } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { useVisibleTerminalQuickCommandHosts } from '@/lib/terminal/quick-commands/use-visible-terminal-quick-command-hosts'
import { isTerminalAgentQuickCommand } from '../../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import type { NativeChatPromptSource } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { isPromptPickerTriggered } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { findNativeChatTabOwnerWorktreeId } from '../../pane/ownership/native-chat-tab-owner'

const NO_PROMPTS: readonly NativeChatPromptSource[] = []

/** Saved agent prompts for the `/` menu: the chat project's prompts, then global ones, from this
 *  computer and the chat's remote host. Floating workspaces have no project: global prompts only.
 *  Read while the caret is in a `/` token, not only while the menu is open: for an agent without a
 *  picker profile, whether a mid-prompt `/word` names a prompt decides if the menu opens, and that
 *  needs the list, so one non-forced load per connection can run with the menu closed.
 *  `refreshRemote` forces a reload; call it only when the menu opens. */
export function useNativeChatPickerPrompts(args: {
  terminalTabId: string
  worktreeId: string | undefined
  draft: string
  caret: number
  disabled: boolean
  recalledFromHistory: boolean
}): {
  prompts: readonly NativeChatPromptSource[]
  refreshRemote: () => void
  remoteRead: 'pending' | 'failed' | undefined
} {
  const { terminalTabId, draft, caret, disabled, recalledFromHistory } = args
  const enabled =
    !disabled && !recalledFromHistory && isPromptPickerTriggered(draft.slice(0, caret))
  const worktreeId = useAppStore((state) =>
    enabled ? (args.worktreeId ?? findNativeChatTabOwnerWorktreeId(state, terminalTabId)) : null
  )
  const repoId = useAppStore((state) => {
    if (!worktreeId || worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
      return null
    }
    return getIndexedReposById(state.repos, getRepoIdFromWorktreeId(worktreeId))[0]?.id ?? null
  })
  const { hosts, executionHostId, refreshRemoteHost, remoteHostLoadFailed, remoteHostPending } =
    useTerminalQuickCommandHosts(worktreeId ?? '', enabled)
  const visibleHosts = useVisibleTerminalQuickCommandHosts(hosts, executionHostId, repoId)
  const prompts = useMemo(() => {
    const listed = [
      ...visibleHosts.flatMap((host) => host.repoCommands.map((command) => ({ host, command }))),
      ...visibleHosts.flatMap((host) => host.globalCommands.map((command) => ({ host, command })))
    ].flatMap(({ host, command }) =>
      isTerminalAgentQuickCommand(command) ? [{ host, command }] : []
    )
    if (listed.length === 0) {
      return NO_PROMPTS
    }
    const named = new Set(listed.map(({ host }) => host.hostId)).size > 1
    return listed.map(({ host, command }) => ({
      id: `${host.hostId}:${command.id}`,
      label: command.label,
      text: command.prompt,
      ...(named ? { host: host.label } : {})
    }))
  }, [visibleHosts])
  return {
    prompts,
    refreshRemote: refreshRemoteHost,
    remoteRead: remoteHostLoadFailed ? 'failed' : remoteHostPending ? 'pending' : undefined
  }
}
