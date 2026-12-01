import { MessagesSquare } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { projectGroupIdFromRepoId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { Worktree } from '../../../../../shared/worktree/types'
import { botOfFolders, selectFolderAncestors } from '../use-worktree-bot'
import { openMoveToChat } from './move-to-chat-open'

export function WorktreeMoveToChatMenuItem({
  worktree,
  disabled,
  returnFocus
}: {
  worktree: Worktree
  disabled: boolean
  returnFocus: HTMLElement | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const enabled = useBotsEnabled()
  const bots = useBots(enabled)
  const folders = useAppStoreWithHostStatuses((state, statuses) =>
    selectFolderAncestors(state, statuses, worktree)
  )
  const bot = enabled ? botOfFolders(folders, bots) : null
  if (!bot || projectGroupIdFromRepoId(worktree.repoId) !== null) {
    return null
  }
  return (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={() =>
        openMoveToChat({
          bot,
          worktree,
          returnFocus,
          fallbackFocus:
            returnFocus
              ?.closest('[data-bot-sidebar-entry]')
              ?.querySelector<HTMLElement>('button') ??
            returnFocus?.closest<HTMLElement>('[data-worktree-sidebar]') ??
            null
        })
      }
    >
      <MessagesSquare className="size-3.5" />
      {t('bots.moveToChat.menu', 'Move to chat…')}
    </DropdownMenuItem>
  )
}
