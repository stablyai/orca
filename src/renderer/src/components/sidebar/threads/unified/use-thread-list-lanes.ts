import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import {
  getWorkspaceStatus,
  getWorkspaceStatusGroupKey
} from '#shared/workspace/status/workspace-statuses'
import { getPRLaneKey, PR_GROUP_ORDER } from '#shared/workspace-view/workspace-pr-groups'
import type { AppState } from '@/store/types'
import type { Worktree } from '#shared/worktree/types'
import { translateWorkspaceBoardStatusLabel } from '../../workspace-status/presentation/workspace-board-status-label'
import { useWorkspaceBoardStatuses } from '../../workspace-status/presentation/use-workspace-board-statuses'
import { getPRGroupKey } from '../../worktree-list/grouping/pr-group-key'
import { getSidebarHeaderVisual } from '../../worktree-list/rows/header-visuals'
import type { ThreadListHeading } from './thread-list-projects'

export type ThreadListLanes = {
  headings: readonly ThreadListHeading[]
  keyOf: (worktree: Worktree) => string
}

const samePrCache = (cache: AppState['prCache']) => cache

/** The workspace cards' status or pull request lanes, or null while threads sit under neither. */
export function useThreadListLanes(
  groupBy: UnifiedSidebarView['threadGroupBy']
): ThreadListLanes | null {
  const t = useTranslate()
  const statuses = useWorkspaceBoardStatuses()
  const repoMap = useRepoMap()
  const prCache = useAppStoreKeyWhen(groupBy === 'pr-status', 'prCache', samePrCache, null)
  return useMemo(() => {
    if (groupBy === 'workspace-status') {
      return {
        headings: statuses.map((status) => ({
          key: `threads:${getWorkspaceStatusGroupKey(status.id)}`,
          label: translateWorkspaceBoardStatusLabel(status, t),
          depth: 0,
          visual: getSidebarHeaderVisual({ kind: groupBy, status: status.id }, statuses, t)
        })),
        keyOf: (worktree) =>
          `threads:${getWorkspaceStatusGroupKey(getWorkspaceStatus(worktree, statuses))}`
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
