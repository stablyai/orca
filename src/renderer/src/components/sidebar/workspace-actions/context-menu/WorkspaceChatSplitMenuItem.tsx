import { useMemo, type ComponentType, type ReactNode } from 'react'
import { Columns2, X } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useAppStoreFields, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useTranslate } from '@/i18n/use-translate'
import {
  createWorkspaceChatSplitSelector,
  workspaceChatSplitFields,
  selectedWorkspaceChat,
  useWorkspaceChatSplitStore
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
  const entries = useAppStoreFieldsWhen(!!split, workspaceChatSplitFields, selectEntries, null)
  const available = useAppStoreFields(workspaceChatSplitFields, (state) => {
    const activeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
    return (
      state.activeView === 'terminal' &&
      !state.activePendingCreationId &&
      activeId !== null &&
      activeId !== worktreeId &&
      selectedWorkspaceChat(state, activeId, ownership) !== null &&
      selectedWorkspaceChat(state, worktreeId, ownership)?.owner === owner
    )
  })
  const canOpen = available && !entries?.some((entry) => entry.worktreeId === worktreeId)
  const canClose =
    !entries && split?.panes.some((pane) => pane.worktreeId === worktreeId && pane.owner === owner)
  return (
    <>
      {canOpen && (
        <Item disabled={disabled} onSelect={() => startWorkspaceChatSplit(worktreeId, owner)}>
          <Columns2 className="size-3.5" />
          {entries
            ? t('workspaceChatSplit.add', 'Add chat to split view')
            : split
              ? t('workspaceChatSplit.replaceHidden', 'Replace hidden split view')
              : t('workspaceChatSplit.open', 'View chats side by side')}
        </Item>
      )}
      {canClose && (
        <Item
          disabled={false}
          onSelect={() => {
            if (useWorkspaceChatSplitStore.getState().split === split) {
              useWorkspaceChatSplitStore.setState({ split: null })
            }
          }}
        >
          <X className="size-3.5" />
          {t('workspaceChatSplit.close', 'Close split view')}
        </Item>
      )}
    </>
  )
}
