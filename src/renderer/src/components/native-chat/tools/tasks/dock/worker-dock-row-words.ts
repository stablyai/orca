import type { Translate } from '@/i18n/use-translate'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import {
  workerActivityBadgeLabel,
  workerDockActivityBadge
} from '#shared/orchestration/workers/worker-activity-badge'
import { workerDockAgentFacts } from './worker-dock-agent-facts'
import {
  workerDockKindLabel,
  workerDockPlaceLabel,
  workerDockSpokenTitle,
  workerDockStateLabel
} from './worker-dock-labels'
import { workflowStateWord } from './worker-dock-workflow-words'
import type { WorkerDockRowView } from './WorkerDockRow'
import type { WorkerDockRowDetails } from './WorkerDockRowHoverCard'
import { workerDockWorkflowSummary } from './WorkerDockWorkflowTree'

/** Everything one row says, on its line, in its hover card and to a screen reader. */
export type WorkerDockRowWords = {
  title: string
  /** The accessible name: it always has the state, and says when the note was written. */
  label: string
  /** What follows the title on the line: `lead`, then why it failed or what it does. */
  detail: string
  lead: string
  failure: string
  facts: string
  /** Why the scheduler chose its host, for a worker a selector or spread placed. */
  placed: string
  /** A workflow run's own words, which take the place of `detail`. */
  run: ReturnType<typeof workerDockWorkflowSummary> | null
  card: Omit<WorkerDockRowDetails, 'time' | 'run'>
}

/** What a row and the pill call the worker: its question while it waits on you, else its title. */
export function workerDockRowTitle(row: WorkerDockRowView): string {
  return (row.state === 'needs-you' && row.question?.trim()) || row.title || row.name
}

export function workerDockLoadingWords(t: Translate): WorkerDockRowWords {
  const title = t('components.native-chat.workerDock.loadingWorker', 'Loading worker…')
  const none = { detail: '', lead: '', failure: '', facts: '', placed: '' }
  return { title, label: title, ...none, run: null, card: { title, state: '' } }
}

export function workerDockRowWords(
  t: Translate,
  row: WorkerDockRowView,
  shown: { mixed: boolean; expanded: boolean; doing: string; noteAge: string }
): WorkerDockRowWords {
  const { workflow } = row
  const title = workerDockRowTitle(row)
  const state = stateWords(t, row)
  const run = workflow
    ? workerDockWorkflowSummary(
        t,
        workflow,
        row.state === 'unavailable' || row.state === 'coordinator' ? state : ''
      )
    : null
  const note = currentNote(row)
  const datedNote = note ? `${note} ${shown.noteAge}` : ''
  const failure = workflow || shown.expanded ? '' : failureReason(row)
  const reason = workflow ? (row.reason ?? '') : failure
  const { doing } = shown
  const facts =
    row.facts ??
    (row.kind === 'worker' && row.model ? workerDockAgentFacts({ model: row.model }) : '')
  const lead = lineLead(row, state, note)
  const place = workerDockPlaceLabel(t, row.where)
  const placed = row.placement
    ? t('components.native-chat.workerDock.placedOn', 'Placed on {{host}}: {{why}}', {
        host: row.placement.host,
        why: row.placement.why
      })
    : ''
  return {
    title,
    label: joined([
      shown.mixed ? workerDockKindLabel(t, row.kind) : '',
      workerDockSpokenTitle(row.kind, title),
      row.kind === 'worker' ? agentLabel(row.agent, t) : '',
      run ? run.spoken : state,
      place,
      datedNote,
      reason,
      facts,
      remoteOwnerHint(t, row),
      placed
    ]),
    // Where it runs follows, so every row says which computer it is on.
    detail: joined([lead, failure || doing, place]),
    lead,
    failure,
    facts,
    placed,
    run,
    card: {
      title,
      state:
        run?.visible ||
        (workflow && row.state === 'idle' ? workflowStateWord(t, workflow.state) : state),
      failed: failed(row),
      doing,
      note: datedNote,
      failure: reason,
      facts
    }
  }
}

function joined(parts: string[]): string {
  return parts.filter(Boolean).join(' · ')
}

function failed(row: WorkerDockRowView): boolean {
  return row.state === 'failed' || row.state === 'unexpected'
}

function stateWords(t: Translate, row: WorkerDockRowView): string {
  const activity = workerDockActivityBadge(row)
  if (activity) {
    return workerActivityBadgeLabel(activity, t)
  }
  // Finished work is done; "Idle" is for a worker that could take more.
  return row.ended && !row.workflow
    ? workflowStateWord(t, 'done')
    : workerDockStateLabel(t, row.state)
}

/** What follows the title: a running row's note, or a state that adds to the mark and title. */
function lineLead(row: WorkerDockRowView, state: string, note: string): string {
  switch (row.state) {
    case 'running':
      return note
    // Starting and saving last a moment, so their text would only make the row jump.
    case 'starting':
    case 'saving':
    case 'idle':
    case 'failed':
      return ''
    case 'needs-you':
      return row.question?.trim() ? '' : state
    // Their mark alone does not say what is going on.
    case 'stopping':
    case 'unexpected':
    case 'waiting':
    case 'coordinator':
    case 'unavailable':
      return state
  }
}

/** The worker's progress note, until its work is over or being stopped. */
function currentNote(row: WorkerDockRowView): string {
  const over = row.retired || failed(row) || row.state === 'stopping'
  return !over && row.progressNote?.trim() ? row.progressNote : ''
}

/** Why it failed, on one line. */
function failureReason(row: WorkerDockRowView): string {
  return failed(row) ? (row.reason?.replace(/\s+/g, ' ').trim() ?? '') : ''
}

function agentLabel(agent: AgentType | null | undefined, t: Translate): string {
  return formatAgentTypeLabel(agent, t('components.native-chat.workerDock.unknownAgent', 'Agent'))
}

/** A remote chat's worker is shown, not driven, here: its label says where to act instead. */
function remoteOwnerHint(t: Translate, row: WorkerDockRowView): string {
  return row.kind === 'worker' && row.ownerActionsAvailable === false
    ? t(
        'components.native-chat.workerDock.remoteOwner',
        'Stop or clear this from the computer it runs on'
      )
    : ''
}
