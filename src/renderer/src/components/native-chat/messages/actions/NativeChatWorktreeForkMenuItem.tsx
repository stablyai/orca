import { Bot, GitBranchPlus } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  useNativeChatWorktreeForkOffered,
  type NativeChatWorktreeForkMode
} from './native-chat-worktree-fork'
import { requestNativeChatWorktreeFork } from './native-chat-worktree-fork-requests'

/** Shows the chat tab, then asks its pane to fork it into a new worktree. */
export function openNativeChatWorktreeFork(
  tab: { id: string; worktreeId: string; executionHostId?: ExecutionHostId },
  mode: NativeChatWorktreeForkMode = 'worktree'
): void {
  // The sidebar can name a chat in another workspace, or a host's twin of this one; activateTab alone leaves it hidden.
  const state = useAppStore.getState()
  const host = tab.executionHostId
  if (
    state.activeWorktreeId !== tab.worktreeId ||
    (host !== undefined && state.activeWorkspaceExecutionHostId !== host)
  ) {
    activateAndRevealWorktree(tab.worktreeId, host ? { executionHostId: host } : undefined)
  }
  useAppStore.getState().activateTab(tab.id, { worktreeId: tab.worktreeId })
  requestNativeChatWorktreeFork(tab.id, mode)
}

/** "Fork into New Worktree…" for a chat tab in a git worktree. */
export function NativeChatWorktreeForkMenuItem({
  tab,
  menuKind,
  onComplete
}: {
  tab: { id: string; worktreeId: string }
  menuKind: 'context' | 'dropdown'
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
        <GitBranchPlus className="size-4" />
        {t('components.native-chat.fork.worktree.menu', 'Fork into New Worktree…')}
      </Item>
      <Item
        onSelect={() => {
          openNativeChatWorktreeFork(tab, 'subagent')
          onComplete?.()
        }}
      >
        <Bot className="size-4" />
        {t('components.native-chat.fork.subagent.menu', 'Fork as Background Subagent…')}
      </Item>
    </>
  )
}
