import { memo, useMemo } from 'react'
import { Columns2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  createWorkspaceChatSplitSelector,
  useWorkspaceChatSplitStore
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
  const selectVisible = useMemo(() => {
    const index =
      split?.panes.findIndex((pane) => pane.worktreeId === worktreeId && pane.owner === owner) ?? -1
    const selectEntries = createWorkspaceChatSplitSelector(split, ownership)
    return (state: AppState) => index >= 0 && selectEntries(state)?.[index]?.isActive === true
  }, [split, worktreeId, owner, ownership])
  const visible = useAppStore(selectVisible)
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
