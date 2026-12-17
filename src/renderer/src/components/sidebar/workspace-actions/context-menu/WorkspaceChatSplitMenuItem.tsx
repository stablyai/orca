import { useMemo, type ComponentType, type ReactNode } from 'react'
import { Columns2 } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useAppStoreFields, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useTranslate } from '@/i18n/use-translate'
import {
  createWorkspaceChatSplitSelector,
  selectedWorkspaceChat,
  useWorkspaceChatSplitStore,
  workspaceChatMatchesHost,
  workspaceChatSplitKeys
} from '@/components/native-chat/workspace-split/workspace-chat-split'
import { startWorkspaceChatSplit } from '@/components/native-chat/workspace-split/workspace-chat-split-actions'
import { getActiveSidebarWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

type MenuItem = ComponentType<{ disabled: boolean; onSelect: () => void; children: ReactNode }>

export function WorkspaceChatSplitMenuItem({
  worktreeId,
  owner,
  disabled,
  Item = DropdownMenuItem
}: {
  worktreeId: string
  owner: ExecutionHostId
  disabled: boolean
  /** A bot's row is a context menu, not a dropdown. */
  Item?: MenuItem
}) {
  const t = useTranslate()
  const split = useWorkspaceChatSplitStore((state) => state.split)
  const ownership = useWindowOwnershipSnapshot()
  const selectEntries = useMemo(
    () => createWorkspaceChatSplitSelector(split, ownership),
    [split, ownership]
  )
  const entries = useAppStoreFieldsWhen(split !== null, workspaceChatSplitKeys, selectEntries, null)
  const available = useAppStoreFields(workspaceChatSplitKeys, (state) => {
    const activeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
    return (
      state.activeView === 'terminal' &&
      !state.activePendingCreationId &&
      activeId !== null &&
      activeId !== worktreeId &&
      selectedWorkspaceChat(state, activeId, ownership) !== null &&
      workspaceChatMatchesHost(state, selectedWorkspaceChat(state, worktreeId, ownership), owner)
    )
  })
  if (!available || entries?.some((entry) => entry.worktreeId === worktreeId)) {
    return null
  }
  return (
    <Item disabled={disabled} onSelect={() => startWorkspaceChatSplit(worktreeId, owner)}>
      <Columns2 className="size-3.5" />
      {entries
        ? t('workspaceChatSplit.add', 'Add chat to split view')
        : t('workspaceChatSplit.open', 'View chats side by side')}
    </Item>
  )
}
