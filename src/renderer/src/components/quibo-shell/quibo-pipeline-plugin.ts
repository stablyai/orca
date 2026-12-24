// The Factory plugin's own pipeline rules, so the panel and this view cannot drift apart.
import { createPhaseMapper } from '../../../../../resources/plugins/launch/quibo.quibo-factory/worker/phase-columns.mjs'
import {
  createStatusRules,
  toTicketCard
} from '../../../../../resources/plugins/launch/quibo.quibo-factory/worker/ticket-card.mjs'
import { engineTicketRow } from '../../../../packages/quibo/src/bridge/engine-reader'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import type { QuiboPipelineRow } from './quibo-pipeline-rows'

export type PipelineStatus = 'all' | 'running' | 'waiting' | 'done'
export type PipelineFilter = { status: PipelineStatus; search: string }

/** The fields this view reads of the plugin's `TicketCard`. */
export type PipelineCard = {
  id: string
  title: string
  reason: string
  pr: { label: string; href: string | null } | null
  ci?: 'passing' | 'failing' | 'pending' | null
  review?: 'approved' | 'changes' | 'pending' | null
  merged?: boolean
  needsHuman: boolean
}
export type PipelineEntry = { card: PipelineCard; phase: number }

/** What the plugin's worker reads from a ticket body about its pull request. */
export type PipelinePullRequestFacts = {
  prs: { number: number; url?: string; repo?: string }[]
  ci: PipelineCard['ci']
  review: PipelineCard['review']
  merged: boolean
}

type FilterModule = {
  PIPELINE_STATUSES: readonly PipelineStatus[]
  NO_PIPELINE_FILTER: PipelineFilter
  filterPipeline: <T extends PipelineEntry>(entries: readonly T[], filter: PipelineFilter) => T[]
}
type ColumnsModule = { COLUMNS: readonly { id: string; title: string }[] }

// A glob keeps the plugin's own `orca` typings out of the renderer typecheck.
const [filterModule] = Object.values(
  import.meta.glob<FilterModule>(
    '../../../../../resources/plugins/launch/quibo.quibo-factory/src/pipeline-filter.ts',
    { eager: true }
  )
)
const [columnsModule] = Object.values(
  import.meta.glob<ColumnsModule>(
    '../../../../../resources/plugins/launch/quibo.quibo-factory/src/columns.ts',
    { eager: true }
  )
)

export const { PIPELINE_STATUSES, NO_PIPELINE_FILTER, filterPipeline } = filterModule
export const { COLUMNS } = columnsModule

/** The phases a ticket can pass: without a workflow it has no spec, and a review only of its pull request. */
export function pipelinePhases({
  phase,
  workflowName,
  prState
}: Pick<QuiboPipelineRow, 'phase' | 'workflowName' | 'prState'>): { id: string; index: number }[] {
  return COLUMNS.map(({ id }, index) => ({ id, index })).filter(
    ({ id, index }) =>
      workflowName !== null ||
      index === phase ||
      (id !== 'spec' && (id !== 'review' || prState !== null))
  )
}

const phaseColumn: (phase: string) => string | null = createPhaseMapper()
const statusRules: unknown = createStatusRules({ waiters: 'human', canaryPattern: '' })
const toCard: (row: unknown, rules: unknown) => PipelineCard = toTicketCard

/** Null when the plugin has no column for the ticket's status, such as one a newer engine adds. */
export function pipelineEntry(
  ticket: QuiboEngineTicket,
  pullRequest: PipelinePullRequestFacts | null,
  prState = ticket.facts?.prState ?? null
): PipelineEntry | null {
  const row = engineTicketRow({ ...ticket, facts: { prState } })
  // It has to be somewhere in the list; the row itself says the phase is not known.
  const column = phaseColumn(row.phase === 'unknown' ? 'queued' : row.phase)
  const phase = COLUMNS.findIndex(({ id }) => id === column)
  return phase === -1
    ? null
    : { card: toCard({ ...row, body: { ...row.body, ...pullRequest } }, statusRules), phase }
}
