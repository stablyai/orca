import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { Repo } from '#shared/repository/repo-types'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import {
  AGENT_LIST_STATUS_RANK,
  agentListHeadingStatus,
  agentListStatusNeedsYou,
  type AgentListStatus
} from '#shared/agent-status/presentation/agent-list-status'
import { activityStatusLabel } from '../../../activity/threads/activity-thread-presentation'
import type { SidebarThread } from '../thread-record'
import { threadAgentStatus } from './thread-mark'
import { getPRLaneKey, PR_GROUP_ORDER } from '#shared/workspace-view/workspace-pr-groups'
import { createThreadReviewSelector } from './thread-review-selector'
import type { Worktree } from '#shared/worktree/types'
import { getSidebarHeaderVisual } from '../../worktree-list/rows/header-visuals'
import type { ThreadListHeading } from './thread-list-projects'
import { WORKING_LANE_KEY } from './unified-thread-rows'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record's type lists exactly these keys.
const AGENT_STATUSES = Object.keys(AGENT_LIST_STATUS_RANK) as AgentListStatus[]

/** Everything that needs the user shares one lane. */
const laneStatus = (status: AgentListStatus): AgentListStatus =>
  agentListStatusNeedsYou(status) ? 'waiting' : agentListHeadingStatus(status)

const agentLaneKey = (status: ReturnType<typeof threadAgentStatus>): string =>
  status === 'working' ? WORKING_LANE_KEY : `threads:agent:${status}`

// Folded by default, Working is one line above what needs reading.
const laneRank = (status: AgentListStatus): number =>
  status === 'working' ? -1 : AGENT_LIST_STATUS_RANK[status]

export type ThreadListLanes = {
  headings: readonly ThreadListHeading[]
  keyOf: (worktree: Worktree, thread?: SidebarThread) => string
}

/** Agent status or pull request lanes, or null while threads sit under neither. */
export function useThreadListLanes(
  groupBy: UnifiedSidebarView['threadGroupBy'],
  repoMap: Map<string, Repo>,
  active: readonly SidebarThread[],
  shownWorkspaces: ReadonlySet<Worktree>
): ThreadListLanes | null {
  const t = useTranslate()
  const byReview = groupBy === 'pr-status'
  const selectReviews = useMemo(
    () => (byReview ? createThreadReviewSelector(repoMap, active, shownWorkspaces) : () => null),
    [byReview, repoMap, active, shownWorkspaces]
  )
  const reviews = useAppStoreKeyWhen(byReview, 'prCache', selectReviews, null)
  return useMemo<ThreadListLanes | null>(() => {
    if (groupBy === 'agent-status') {
      const agentStatuses = AGENT_STATUSES.filter((status) => laneStatus(status) === status).sort(
        (a, b) => laneRank(a) - laneRank(b)
      )
      return {
        headings: [
          ...agentStatuses.map((status) => ({
            key: agentLaneKey(status),
            label:
              status === 'waiting'
                ? t('sidebar.cardSlot.needsYou', 'Needs you')
                : activityStatusLabel(status, t),
            depth: 0,
            agentStatus: status,
            visual: null
          })),
          {
            key: 'threads:agent:open',
            label: t('threads.open', 'Open'),
            depth: 0,
            visual: null
          },
          {
            key: 'threads:agent:closed',
            label: t('threads.closed', 'Closed'),
            depth: 0,
            visual: null
          }
        ],
        keyOf: (_, thread) => {
          const status = thread ? threadAgentStatus(thread) : 'open'
          return agentLaneKey(
            status === 'open' || status === 'closed' ? status : laneStatus(status)
          )
        }
      }
    }
    if (groupBy === 'pr-status' && reviews) {
      return {
        headings: PR_GROUP_ORDER.map((prGroup) => {
          const visual = getSidebarHeaderVisual({ kind: groupBy, prGroup }, [], t)
          return {
            key: `threads:${getPRLaneKey(prGroup)}`,
            label: visual.label ?? prGroup,
            depth: 0,
            visual
          }
        }),
        keyOf: (worktree) => `threads:${getPRLaneKey(reviews.get(worktree) ?? 'in-progress')}`
      }
    }
    return null
  }, [groupBy, reviews, t])
}
