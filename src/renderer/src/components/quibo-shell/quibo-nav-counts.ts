import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { QuiboOrgApps } from './quibo-org-apps'
import { pipelineComputers } from './quibo-pipeline-computers'
import { pipelineEntry } from './quibo-pipeline-plugin'
import { engineStatusCategory } from './quibo-task-items'
import { stateOfCategory } from './quibo-ticket-visibility'
import type { QuiboShellState } from './use-quibo-shell-state'

/** A sidebar count; `value` is null when it could not be read. */
export type QuiboNavCount = {
  value: number | null
  /** Some of it could not be read, so there may be more. */
  partial?: boolean
}
/** An item without a count is still being read. */
export type QuiboNavCounts = Partial<Record<'tasks' | 'factory' | 'apps', QuiboNavCount>>

/** Zero is only a count once everything behind it was read. */
export function navCount(
  value: number,
  { loading, unread }: { loading: boolean; unread: boolean }
): QuiboNavCount | undefined {
  if (value > 0) {
    return { value, partial: unread }
  }
  return unread ? { value: null } : loading ? undefined : { value: 0 }
}

/** The rows on the Pipeline board that are not finished. */
export function pipelineNavCount(
  {
    activeComputer,
    snapshot,
    fleet,
    workItems
  }: Pick<QuiboShellState, 'activeComputer' | 'snapshot' | 'fleet' | 'workItems'>,
  activeOrg: QuiboOrgSummary
): QuiboNavCount | undefined {
  const computers = pipelineComputers({ activeComputer, activeOrg, snapshot, fleet })
  return navCount(
    workItems.tickets.filter(
      (ticket) =>
        ticket.source?.orgName === activeOrg.name &&
        stateOfCategory(engineStatusCategory(ticket)) !== 'finished' &&
        pipelineEntry(ticket, null)
    ).length,
    {
      loading: computers.some(({ state }) => state === 'loading'),
      unread: computers.some(
        ({ state, snapshot: read }) =>
          state === 'offline' || Boolean(read?.unread?.includes('tickets'))
      )
    }
  )
}

export function appsNavCount({ apps, loading, unread }: QuiboOrgApps): QuiboNavCount | undefined {
  return navCount(apps.length, { loading, unread: unread.length > 0 })
}
