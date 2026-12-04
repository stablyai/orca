import { Columns2 } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { selectedWorkspaceChat } from '@/components/native-chat/workspace-split/workspace-chat-split'
import { startWorkspaceChatSplit } from '@/components/native-chat/workspace-split/workspace-chat-split-actions'
import { getActiveSidebarWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export function WorkspaceChatSplitMenuItem({
  worktreeId,
  owner,
  disabled
}: {
  worktreeId: string
  owner: ExecutionHostId
  disabled: boolean
}) {
  const t = useTranslate()
  const available = useAppStore((state) => {
    const activeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
    return (
      state.activeView === 'terminal' &&
      !state.activePendingCreationId &&
      activeId !== null &&
      activeId !== worktreeId &&
      selectedWorkspaceChat(state, activeId) !== null &&
      selectedWorkspaceChat(state, worktreeId)?.owner === owner
    )
  })
  if (!available) {
    return null
  }
  return (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={() => startWorkspaceChatSplit(worktreeId, owner)}
    >
      <Columns2 className="size-3.5" />
      {t('workspaceChatSplit.open', 'View chats side by side')}
    </DropdownMenuItem>
  )
}
