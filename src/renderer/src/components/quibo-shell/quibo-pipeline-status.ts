import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import type { QuiboPipelineRow } from './quibo-pipeline-rows'

export const PIPELINE_GROUPS = ['running', 'needs-review', 'stuck', 'merged'] as const
export type PipelineGroup = (typeof PIPELINE_GROUPS)[number]
export type PipelineGroupFilter = PipelineGroup | 'all'

/** Null for a ticket no group describes, such as a queued one; it is listed only under All. */
export function pipelineGroup(
  status: QuiboEngineTicket['status'],
  { prState, card, run, gaps }: Pick<QuiboPipelineRow, 'prState' | 'card' | 'run' | 'gaps'>
): PipelineGroup | null {
  switch (status) {
    case 'needs-owner':
      return 'stuck'
    case 'needs-approval':
      return 'needs-review'
    case 'running':
    case 'stopping':
      return 'running'
  }
  if (prState === 'merged') {
    return 'merged'
  }
  // Without a branch rule GitHub never asks for a review, so an open one nobody decided on counts too.
  const undecided = prState === 'open' && card.review === null && gaps.review !== null
  if (status !== 'cancelled' && prState !== 'closed' && (card.review === 'pending' || undecided)) {
    return 'needs-review'
  }
  return status === 'waiting' && run ? 'running' : null
}

export function countPipelineGroups(
  rows: readonly QuiboPipelineRow[]
): Record<PipelineGroupFilter, number> {
  const counts = { all: rows.length, running: 0, 'needs-review': 0, stuck: 0, merged: 0 }
  for (const { group } of rows) {
    if (group) {
      counts[group] += 1
    }
  }
  return counts
}
