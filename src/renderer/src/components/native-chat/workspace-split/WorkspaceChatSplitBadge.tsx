import { memo } from 'react'
import { Columns2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  createWorkspaceChatSplitSelector,
  workspaceChatSplitFields,
  useWorkspaceChatSplitStore,
  type WorkspaceChatSplit
} from './workspace-chat-split'

type Ownership = ReturnType<typeof useWindowOwnershipSnapshot>
type SplitSelector = ReturnType<typeof createWorkspaceChatSplitSelector>
type SplitState = Parameters<SplitSelector>[0]
type BadgeSelection = {
  owner: ExecutionHostId
  visible: (state: SplitState, ownership: Ownership) => boolean
}

// The sidebar rows share one validation pass. Changing the layout keeps the same panes.
type BadgeCache = WeakMap<WorkspaceChatSplit['panes'], Map<string, BadgeSelection>>
const gridBadges: BadgeCache = new WeakMap()
const expandedBadges: BadgeCache = new WeakMap()

function createBadges(split: WorkspaceChatSplit): Map<string, BadgeSelection> {
  let cache: { ownership: Ownership; select: SplitSelector } | undefined
  let previous: SplitState | undefined
  let entries: ReturnType<SplitSelector> = null
  function selectEntries(state: SplitState, ownership: Ownership) {
    if (cache?.ownership !== ownership) {
      cache = { ownership, select: createWorkspaceChatSplitSelector(split, ownership) }
      previous = undefined
    }
    if (!previous || workspaceChatSplitFields.some((key) => previous?.[key] !== state[key])) {
      entries = cache.select(state)
      previous = state
    }
    return entries
  }
  return new Map(
    split.panes.map((pane, index) => [
      pane.worktreeId,
      {
        owner: pane.owner,
        visible: (state, ownership) => selectEntries(state, ownership)?.[index]?.isActive === true
      }
    ])
  )
}

function badgeFor(split: WorkspaceChatSplit | null, worktreeId: string, owner: ExecutionHostId) {
  if (!split) {
    return null
  }
  const badgesByPanes = split.expanded ? expandedBadges : gridBadges
  let badges = badgesByPanes.get(split.panes)
  if (!badges) {
    badges = createBadges(split)
    badgesByPanes.set(split.panes, badges)
  }
  const badge = badges.get(worktreeId)
  return badge?.owner === owner ? badge : null
}

export const WorkspaceChatSplitBadge = memo(function WorkspaceChatSplitBadge({
  worktreeId,
  owner
}: {
  worktreeId: string
  owner: ExecutionHostId
}) {
  const badge = useWorkspaceChatSplitStore(({ split }) => badgeFor(split, worktreeId, owner))
  return badge ? <SplitMemberBadge worktreeId={worktreeId} badge={badge} /> : null
})

function SplitMemberBadge({ worktreeId, badge }: { worktreeId: string; badge: BadgeSelection }) {
  const t = useTranslate()
  const ownership = useWindowOwnershipSnapshot()
  const visible = useAppStoreFields(workspaceChatSplitFields, (state) =>
    badge.visible(state, ownership)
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
}
