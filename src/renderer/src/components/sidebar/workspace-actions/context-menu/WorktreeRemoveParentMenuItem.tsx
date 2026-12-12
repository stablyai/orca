import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import React from 'react'
import { FolderInput, Unlink } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import {
  botOfFolders,
  selectFolderAncestors,
  type BotOwnerMatcher
} from '@/components/bots/use-worktree-bot'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import type { BotHomeOwner } from '../../../../../../shared/bots/bot-homes'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'

const NO_FOLDERS: readonly FolderWorkspace[] = []

export type WorktreeRemoveParentAction = {
  readonly kind: 'move-to-project' | 'remove-from-parent'
  readonly label: string
}

export function getWorktreeRemoveParentAction(
  args: {
    worktree: Pick<Worktree, 'id' | 'hostId' | 'botOwner'>
    folderAncestors: readonly FolderWorkspace[]
    bots: readonly BotHomeOwner[]
    matchBotOwner?: BotOwnerMatcher | ((row: Pick<Worktree, 'botOwner' | 'hostId'>) => unknown)
  },
  t: Translate = translate
): WorktreeRemoveParentAction {
  const isBotWorkspace =
    Boolean(args.matchBotOwner?.(args.worktree)) ||
    botOfFolders(args.folderAncestors, args.bots) !== null
  return isBotWorkspace
    ? {
        kind: 'move-to-project',
        label: t('bots.workspaces.moveToProject', 'Move to Project')
      }
    : {
        kind: 'remove-from-parent',
        label: t('auto.components.sidebar.WorktreeContextMenu.579b1a8e61', 'Remove from Parent')
      }
}

/** Unlinking a bot's workspace moves it out from under the bot and back to its project. */
export function WorktreeRemoveParentMenuItem({
  worktree,
  matchBotOwner,
  onSelect,
  disabled
}: {
  worktree: Pick<Worktree, 'id' | 'hostId' | 'botOwner'>
  matchBotOwner?: BotOwnerMatcher
  onSelect: () => void
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // With bots off, the home is an ordinary folder and the workspace already shows in its project.
  const botsEnabled = useBotsEnabled()
  const activeMatcher = botsEnabled ? matchBotOwner : undefined
  const folders = useAppStoreWithHostStatuses((s, statuses) =>
    botsEnabled && !activeMatcher?.(worktree)
      ? selectFolderAncestors(s, statuses, worktree)
      : NO_FOLDERS
  )
  const bots = useBots(folders.length > 0)
  const action = getWorktreeRemoveParentAction(
    {
      worktree,
      folderAncestors: folders,
      bots,
      matchBotOwner: activeMatcher
    },
    t
  )
  return (
    <DropdownMenuItem onSelect={onSelect} disabled={disabled}>
      {action.kind === 'move-to-project' ? (
        <FolderInput className="size-3.5" />
      ) : (
        <Unlink className="size-3.5" />
      )}
      {action.label}
    </DropdownMenuItem>
  )
}
