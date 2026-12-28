import { Bot, GitBranchPlus } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  useNativeChatWorktreeForkOffered,
  type NativeChatWorktreeForkMode
} from './native-chat-worktree-fork'
import { requestNativeChatWorktreeFork } from './native-chat-worktree-fork-requests'

/** Shows the chat tab, then asks its pane to fork it into a new worktree. */
export function openNativeChatWorktreeFork(
  tab: { id: string; worktreeId: string },
  mode: NativeChatWorktreeForkMode = 'worktree'
): void {
  // Why: only the active workspace mounts the chat pane that consumes the request.
  if (
    useAppStore.getState().activeWorktreeId !== tab.worktreeId &&
    !activateAndRevealWorkspace(tab.worktreeId)
  ) {
    return
  }
  useAppStore.getState().activateTab(tab.id, { worktreeId: tab.worktreeId })
  requestNativeChatWorktreeFork(tab.id, mode)
}

/** "Fork into New Worktree…" for a chat tab in a git worktree. */
export function NativeChatWorktreeForkMenuItem({
  tab,
  menuKind,
  iconClassName = 'size-4',
  onComplete
}: {
  tab: { id: string; worktreeId: string }
  menuKind: 'context' | 'dropdown'
  iconClassName?: string
  onComplete?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const offered = useNativeChatWorktreeForkOffered(tab.worktreeId)
  if (!offered) {
    return null
  }
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  return (
    <>
      <Item
        onSelect={() => {
          openNativeChatWorktreeFork(tab)
          onComplete?.()
        }}
      >
        <GitBranchPlus className={iconClassName} />
        {t('components.native-chat.fork.worktree.menu', 'Fork into New Worktree…')}
      </Item>
      <Item
        onSelect={() => {
          openNativeChatWorktreeFork(tab, 'subagent')
          onComplete?.()
        }}
      >
        <Bot className={iconClassName} />
        {t('components.native-chat.fork.subagent.menu', 'Fork as Background Subagent…')}
      </Item>
    </>
  )
}
