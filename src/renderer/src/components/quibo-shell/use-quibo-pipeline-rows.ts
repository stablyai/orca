import { useMemo } from 'react'
import { engineTicketSlug } from '../../../../packages/quibo/src/workers/worker-list'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { pipelineComputers, type QuiboPipelineComputer } from './quibo-pipeline-computers'
import {
  buildPipelineRows,
  cloudSessionsByTicketId,
  workspacesByTicketSlug,
  type QuiboPipelineRow
} from './quibo-pipeline-rows'
import type { QuiboCloudSessionsByComputer } from './use-quibo-cloud-sessions'
import { useQuiboPipelineReviews } from './use-quibo-pipeline-reviews'
import type { QuiboShellState } from './use-quibo-shell-state'

export type QuiboPipelineData = {
  state: Pick<QuiboShellState, 'activeComputer' | 'snapshot' | 'fleet' | 'workItems'>
  activeOrg: QuiboOrgSummary
  /** The selected computer's projects. */
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
  cloudSessions: QuiboCloudSessionsByComputer
}

export function usePipelineRows({
  state,
  activeOrg,
  repos,
  worktreesByRepo,
  cloudSessions
}: QuiboPipelineData): {
  computers: QuiboPipelineComputer[]
  rows: QuiboPipelineRow[]
  unknown: number
} {
  const { activeComputer, snapshot, fleet, workItems } = state
  const computers = useMemo(
    () => pipelineComputers({ activeComputer, activeOrg, snapshot, fleet }),
    [activeComputer, activeOrg, snapshot, fleet]
  )
  // Why: a computer without this organisation reports another one, whose tickets do not belong here.
  const tickets = useMemo(
    () => workItems.tickets.filter((ticket) => ticket.source?.orgName === activeOrg.name),
    [workItems, activeOrg.name]
  )
  // A string, so a poll that brings the same tickets does not restart the review reads.
  const slugs = tickets.map(engineTicketSlug).sort().join(' ')
  const workspaces = useMemo(() => {
    const wanted = new Set(slugs.split(' '))
    const open = repos.flatMap((repo) =>
      (worktreesByRepo[repo.id] ?? [])
        .filter((worktree) => !worktree.isArchived)
        .map((worktree) => ({ ...worktree, repo, worktree }))
    )
    return new Map([...workspacesByTicketSlug(open)].filter(([slug]) => wanted.has(slug)))
  }, [slugs, repos, worktreesByRepo])
  const targets = useMemo(() => [...workspaces.values()], [workspaces])
  const reviews = useQuiboPipelineReviews(targets)

  const { rows, unknown } = useMemo(
    () =>
      buildPipelineRows({
        tickets,
        snapshotOf: (ticket) =>
          computers.find(({ computer }) => computer.id === ticket.source?.computerId)?.snapshot ??
          (snapshot?.org.name === activeOrg.name ? snapshot : null),
        workspaces,
        reviews,
        cloudSessions: cloudSessionsByTicketId(cloudSessions, fleet, activeOrg.name)
      }),
    [tickets, computers, snapshot, activeOrg.name, workspaces, reviews, cloudSessions, fleet]
  )
  return { computers, rows, unknown }
}
