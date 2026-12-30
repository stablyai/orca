import { GitBranchPlus } from 'lucide-react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { Worktree } from '#shared/worktree/types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { openNativeChatWorktreeFork } from '../../../native-chat/messages/actions/NativeChatWorktreeForkMenuItem'
import { useNativeChatWorktreeForkOffered } from '../../../native-chat/messages/actions/native-chat-worktree-fork'
import {
  findAmbiguousWorktreeIds,
  getPaletteOwnershipWorktreeIds,
  isUnifiedTabOwnedByWorktree
} from '@/lib/workspace/ownership/unified-tab-host-ownership'

const NO_TABS: readonly Tab[] = []

type ForkWorktree = Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>

/** The row's chats, most recently used first; the same worktree ID on another host lists its own. */
function workspaceChats(tabs: readonly Tab[], worktree: ForkWorktree, ambiguous: boolean): Tab[] {
  const ambiguousIds = new Set(ambiguous ? [worktree.id] : [])
  return tabs
    .filter(
      (tab) =>
        tab.contentType === 'agent-session' &&
        isTuiAgent(tab.agentSessionAgent) &&
        isUnifiedTabOwnedByWorktree(tab, worktree, ambiguousIds)
    )
    .sort((left, right) => (right.lastFocusedAt ?? 0) - (left.lastFocusedAt ?? 0))
}

/** "Fork Chat into New Worktree": the only chat directly, or a pick of the workspace's chats. */
export function WorktreeChatForkMenuItems({
  worktree,
  rowHostId,
  disabled
}: {
  worktree: ForkWorktree
  /** The row's own host, resolved even for a hostless row, so a same-ID twin elsewhere never answers for it. */
  rowHostId: ExecutionHostId
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { id: worktreeId, hostId: executionHostId } = worktree
  const tabs = useAppStoreKey(
    'unifiedTabsByWorktree',
    (byWorktree) => byWorktree[worktreeId] ?? NO_TABS
  )
  const ambiguous = useAppStoreFields(['folderWorkspaces', 'worktreesByRepo'], (state) =>
    findAmbiguousWorktreeIds(getPaletteOwnershipWorktreeIds(state)).has(worktreeId)
  )
  const offered = useNativeChatWorktreeForkOffered(
    worktreeId,
    rowHostId,
    worktree.runtimeOwnerEnvironmentId
  )
  const chats = workspaceChats(tabs, worktree, ambiguous)
  if (chats.length === 0 || !offered) {
    return null
  }
  const label = t('components.native-chat.fork.worktree.sidebarMenu', 'Fork Chat into New Worktree')
  if (chats.length === 1) {
    return (
      <DropdownMenuItem
        disabled={disabled}
        onSelect={() =>
          openNativeChatWorktreeFork({ id: chats[0].id, worktreeId, executionHostId })
        }
      >
        <GitBranchPlus className="size-3.5" />
        {`${label}…`}
      </DropdownMenuItem>
    )
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={disabled}>
        <GitBranchPlus className="size-3.5" />
        {label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {chats.map((chat) => (
          <DropdownMenuItem
            key={chat.id}
            onSelect={() =>
              openNativeChatWorktreeFork({ id: chat.id, worktreeId, executionHostId })
            }
          >
            <span className="truncate">{chat.customLabel || chat.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
