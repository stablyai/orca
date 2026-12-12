import type { KeyboardEvent } from 'react'
import { translate } from '@/i18n/i18n'
import type { SlashCommandSuggestion } from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import {
  withNativeChatWorkspaceCommands,
  type NativeChatWorkspaceCommandName
} from '../../../../../../shared/native-chat/input/commands/native-chat-workspace-commands'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import {
  folderWorkspaceMentionToken,
  newWorktreeMentionToken,
  repoMentionToken,
  worktreeMentionToken
} from '../../../../../../shared/bots/bot-workspace-mention-context'
import type {
  WorkspacePickerRepoItem,
  WorkspacePickerWorktreeItem
} from '../../../../../../shared/bots/bot-workspace-picker-search'
import { recordRecentWorkspaceMention } from '../../native-chat-recent-workspace-mentions'

export function withNativeChatWorkspaceRows(
  commands: readonly SlashCommandSuggestion[]
): SlashCommandSuggestion[] {
  return withNativeChatWorkspaceCommands(commands, {
    repo: translate(
      'components.native-chat.workspaceCommand.repoDescription',
      'Select a repository for this prompt'
    ),
    repoArgumentHint: translate('components.native-chat.workspaceCommand.repoHint', '<repo>'),
    worktree: translate(
      'components.native-chat.workspaceCommand.worktreeDescription',
      'Select a worktree for this prompt'
    ),
    worktreeArgumentHint: translate(
      'components.native-chat.workspaceCommand.worktreeHint',
      '<worktree>'
    )
  })
}

export type WorkspacePickerChoice =
  | { kind: 'repo'; repo: WorkspacePickerRepoItem }
  | { kind: 'worktree'; worktree: WorkspacePickerWorktreeItem }
  | { kind: 'new-worktree'; repo?: WorkspacePickerRepoItem }

export type NativeChatWorkspacePickerState = {
  open: boolean
  command: NativeChatWorkspaceCommandName | null
  query: string
  triggerKey: string | null
  scopedRepo: WorkspacePickerRepoItem | null
  showAllRepos: boolean
  toggleShowAllRepos: () => void
  items: readonly WorkspacePickerChoice[]
  activeIndex: number
  setActiveIndex: (index: number) => void
  choose: (item: WorkspacePickerChoice) => void
  dismiss: () => void
  onKey: (event: KeyboardEvent<HTMLElement>) => boolean
}

export type NativeChatWorkspaceCommand = {
  picker: NativeChatWorkspacePickerState
  matchesDraft: (draft: string) => boolean
  consume: (draft: string) => boolean
  interceptPick: <TItem extends NativeChatPickerItem>(
    pick: (item: TItem) => void
  ) => (item: TItem) => void
}

export function shouldShowNewWorktreeOption(
  query: string,
  scopedRepo: WorkspacePickerRepoItem | null,
  showAllRepos: boolean
): boolean {
  if (scopedRepo && !showAllRepos && scopedRepo.kind === 'folder') {
    return false
  }
  const trimmed = query.trim().toLowerCase()
  return !trimmed || 'create new worktree'.includes(trimmed)
}

export function choiceToMentionToken(choice: WorkspacePickerChoice): string {
  if (choice.kind === 'repo') {
    const { repo } = choice
    recordRecentWorkspaceMention('repo', `${repo.hostId}:${repo.id}`)
    return repoMentionToken(repo, repo.server)
  }
  if (choice.kind === 'worktree') {
    const { worktree } = choice
    recordRecentWorkspaceMention('worktree', `${worktree.hostId}:${worktree.id}`)
    return worktree.isFolderWorkspace
      ? folderWorkspaceMentionToken(
          { id: worktree.id, name: worktree.displayName },
          worktree.server
        )
      : worktreeMentionToken(
          { id: worktree.id, label: worktree.branch || worktree.displayName },
          worktree.server
        )
  }
  return newWorktreeMentionToken(choice.repo, choice.repo?.server)
}
