import { AppWindow, History } from 'lucide-react'
import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import {
  AGENT_LIST_STATUS_RANK,
  agentListStatusNeedsYou,
  type AgentListStatus
} from '#shared/agent-status/presentation/agent-list-status'
import { activityStatusLabel } from '../../../activity/threads/activity-thread-presentation'
import type { SidebarThread } from '../thread-record'
import { threadAgentStatus } from './thread-mark'
import { getPRLaneKey, PR_GROUP_ORDER } from '#shared/workspace-view/workspace-pr-groups'
import type { AppState } from '@/store/types'
import type { Worktree } from '#shared/worktree/types'
import { useWorkspaceBoardStatuses } from '../../workspace-status/presentation/use-workspace-board-statuses'
import { getPRGroupKey } from '../../worktree-list/grouping/pr-group-key'
import { getSidebarHeaderVisual } from '../../worktree-list/rows/header-visuals'
import type { ThreadListHeading } from './thread-list-projects'

export type ThreadListLanes = {
  headings: readonly ThreadListHeading[]
  keyOf: (worktree: Worktree, thread?: SidebarThread) => string
}

const samePrCache = (cache: AppState['prCache']) => cache

/** Agent status or pull request lanes, or null while threads sit under neither. */
export function useThreadListLanes(
  groupBy: UnifiedSidebarView['threadGroupBy']
): ThreadListLanes | null {
  const t = useTranslate()
  const statuses = useWorkspaceBoardStatuses()
  const repoMap = useRepoMap()
  const prCache = useAppStoreKeyWhen(groupBy === 'pr-status', 'prCache', samePrCache, null)
  return useMemo<ThreadListLanes | null>(() => {
    if (groupBy === 'agent-status') {
      const agentStatuses = (Object.keys(AGENT_LIST_STATUS_RANK) as AgentListStatus[])
        .filter((status) => !agentListStatusNeedsYou(status) || status === 'waiting')
        .sort((a, b) => AGENT_LIST_STATUS_RANK[a] - AGENT_LIST_STATUS_RANK[b])
      return {
        headings: [
          ...agentStatuses.map((status) => ({
            key: `threads:agent:${status}`,
            label:
              status === 'waiting'
                ? t('sidebar.cardSlot.needsYou', 'Needs you')
                : activityStatusLabel(status, t),
            depth: 0,
            agentStatus: status
          })),
          {
            key: 'threads:agent:open',
            label: t('threads.open', 'Open'),
            depth: 0,
            visual: { icon: AppWindow, tone: 'text-muted-foreground' }
          },
          {
            key: 'threads:agent:closed',
            label: t('threads.closed', 'Closed'),
            depth: 0,
            visual: { icon: History, tone: 'text-muted-foreground' }
          }
        ],
        keyOf: (_, thread) => {
          const status = thread ? threadAgentStatus(thread) : 'open'
          return `threads:agent:${status !== 'open' && status !== 'closed' && agentListStatusNeedsYou(status) ? 'waiting' : status}`
        }
      }
    }
    if (groupBy === 'pr-status') {
      return {
        headings: PR_GROUP_ORDER.map((prGroup) => {
          const visual = getSidebarHeaderVisual({ kind: groupBy, prGroup }, statuses, t)
          return {
            key: `threads:${getPRLaneKey(prGroup)}`,
            label: visual.label ?? prGroup,
            depth: 0,
            visual
          }
        }),
        keyOf: (worktree) => `threads:${getPRLaneKey(getPRGroupKey(worktree, repoMap, prCache))}`
      }
    }
    return null
  }, [groupBy, statuses, repoMap, prCache, t])
}
