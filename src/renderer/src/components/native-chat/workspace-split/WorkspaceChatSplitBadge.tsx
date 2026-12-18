import { memo, useMemo } from 'react'
import { Columns2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  createWorkspaceChatSplitSelector,
  useWorkspaceChatSplitStore,
  workspaceChatMatchesHost,
  workspaceChatSplitKeys
} from './workspace-chat-split'

export const WorkspaceChatSplitBadge = memo(function WorkspaceChatSplitBadge({
  worktreeId,
  owner
}: {
  worktreeId: string
  owner: ExecutionHostId
}) {
  const t = useTranslate()
  const split = useWorkspaceChatSplitStore((state) => state.split)
  const ownership = useWindowOwnershipSnapshot()
  const pane = split?.panes.find((entry) => entry.worktreeId === worktreeId)
  const selectEntries = useMemo(
    () => createWorkspaceChatSplitSelector(split, ownership),
    [split, ownership]
  )
  const visible = useAppStoreFieldsWhen(
    Boolean(pane),
    workspaceChatSplitKeys,
    (state) => workspaceChatMatchesHost(state, pane, owner) && selectEntries(state) !== null,
    false
  )
  if (!visible) {
    return null
  }
  return (
    <Badge
      variant="referenceLabel"
      className="h-4"
      role="img"
      aria-label={t('workspaceChatSplit.visibleLabel', 'Chat visible in split view')}
      data-workspace-chat-split-visible={worktreeId}
    >
      <Columns2 aria-hidden="true" />
      <span className="@max-[15rem]/bot-row:sr-only @max-[15rem]/worktree-card:sr-only">
        {t('workspaceChatSplit.visible', 'In split')}
      </span>
    </Badge>
  )
})
