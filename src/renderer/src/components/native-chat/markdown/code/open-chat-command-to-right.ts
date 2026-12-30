import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { captureLinkOpenIntent } from '@/lib/links/placement/link-open-intent'
import { pickAdjacentLinkOpenGroupId } from '@/lib/links/placement/adjacent-link-open-group'
import { openNewTerminalTabInWorkspace } from '@/store/terminals/tabs/creation/terminal-active-workspace-creation'
import type { NativeChatCommandSource } from './native-chat-command-source'
import type { ChatShellCommand } from './chat-shell-command'

export async function openChatCommandToRight(
  source: NativeChatCommandSource,
  command: ChatShellCommand
): Promise<void> {
  const { tabId, worktreeId, cwd, environmentId } = source
  const state = useAppStore.getState()
  const groupId = captureLinkOpenIntent(state, worktreeId, tabId)?.initialGroupId
  const groups = state.groupsByWorktree[worktreeId]
  if (!groupId || !groups?.some((group) => group.id === groupId)) {
    throw new Error(
      translate(
        'components.native-chat.commandHostUnavailable',
        'The chat workspace is unavailable.'
      )
    )
  }
  const layout = state.layoutByWorktree[worktreeId]
  const right =
    layout && pickAdjacentLinkOpenGroupId({ layout, groups, sourceGroupId: groupId, side: 'right' })
  await openNewTerminalTabInWorkspace(useAppStore.getState, worktreeId, right ?? undefined, {
    split: right ? undefined : { sourceGroupId: groupId, splitDirection: 'right' },
    shell: command.shell,
    command: command.command,
    chat: { env: command.env, cwd, environmentId }
  })
}
