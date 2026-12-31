import React, { useMemo } from 'react'
import { AlertCircle, CheckCircle2 } from 'lucide-react'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { GroupHeaderRow, ProjectWindowMarkerWorktreeRef } from '#shared/sidebar-list/row-types'
import { useProjectAggregateCounts } from './ProjectWindowMarkerRow'

function worktreeRefsOf(row: GroupHeaderRow): ProjectWindowMarkerWorktreeRef[] {
  // A header drawn for one host keeps every host's ids; only its own count here.
  if (row.hostWorktreeIds && !row.hostId) {
    return [...row.hostWorktreeIds].flatMap(([hostId, ids]) =>
      ids.map((worktreeId) => ({ worktreeId, hostId }))
    )
  }
  const hostId = row.hostId ?? (row.repo ? getRepoExecutionHostId(row.repo) : undefined)
  return hostId ? (row.worktreeIds ?? []).map((worktreeId) => ({ worktreeId, hostId })) : []
}

/** Compact tree: a folded project's most urgent agent state and its workspace count. */
export function CollapsedProjectStatus({
  row,
  collapsed
}: {
  row: GroupHeaderRow
  collapsed: boolean
}): React.JSX.Element | null {
  return collapsed && row.treeRow === 'group' ? <FoldedProjectStatus row={row} /> : null
}

function FoldedProjectStatus({ row }: { row: GroupHeaderRow }): React.JSX.Element {
  const t = useTranslate()
  const worktreeRefs = useMemo(() => worktreeRefsOf(row), [row])
  const { needsYou, failed, working, done } = useProjectAggregateCounts(worktreeRefs)
  const status =
    needsYou > 0
      ? {
          label: t('sidebar.windowMarker.aggregateNeedsYou', '{{count}} needs you', {
            count: needsYou
          }),
          icon: <AgentQuestionIcon className="size-3.5" />
        }
      : failed > 0
        ? {
            label: t('sidebar.windowMarker.aggregateFailed', '{{count}} failed', { count: failed }),
            icon: <AlertCircle className="size-3 text-destructive" aria-hidden="true" />
          }
        : working > 0
          ? {
              label: t('sidebar.windowMarker.aggregateWorking', '{{count}} working', {
                count: working
              }),
              icon: <AgentWorkingSpinner size={10} />
            }
          : done > 0
            ? {
                label: t('sidebar.windowMarker.aggregateDone', '{{count}} done', { count: done }),
                icon: <CheckCircle2 className="size-3 text-status-success" aria-hidden="true" />
              }
            : null
  return (
    <span className="mr-1.5 ml-auto flex shrink-0 items-center gap-1.5 text-3xs leading-none text-muted-foreground tabular-nums">
      {status ? (
        <span
          role="img"
          aria-label={status.label}
          title={status.label}
          className="inline-flex size-3.5 items-center justify-center"
        >
          {status.icon}
        </span>
      ) : null}
      {row.count}
    </span>
  )
}
