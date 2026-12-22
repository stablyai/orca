import type { Ticket, TicketEvent, WorkflowStep } from '../contracts'
import type { Merged, Move, Position, StepNote } from './position'

export const MAX_RETURNS = 3

export const mergeStepAt = (steps: WorkflowStep[]): number =>
  steps.findIndex(({ passesOn }) => passesOn === 'merge')

/** An earlier round's merge never counts for this one. */
export const mergeCounts = (
  { mergesFrom }: Pick<Position, 'mergesFrom'>,
  mergedAt: string
): boolean => mergesFrom === null || Date.parse(mergedAt) > Date.parse(mergesFrom)

/** Forgets every merge so far, also one whose time GitHub's clock put after ours. */
const newRoundOfMerges = ({ merged }: Position, now: Date) => ({
  merged: null,
  mergesFrom: new Date(Math.max(now.getTime(), merged ? Date.parse(merged.at) : 0)).toISOString()
})

/** What going back to `target` undoes: a PASS given after it, and a merge it was past. */
function undone(
  position: Position,
  steps: WorkflowStep[],
  index: number,
  target: number,
  now: Date
) {
  const { tested } = position
  const testedAt = steps.findIndex(({ name }) => name === tested?.step)
  const merge = mergeStepAt(steps)
  return {
    tested: testedAt < target ? tested : null,
    ...(target <= merge && index > merge ? newRoundOfMerges(position, now) : {})
  }
}

/** The steps' own place when they are unchanged, else the only step with that name; -1 if gone. */
export function placeOf({ step, stepIndex }: Position, steps: WorkflowStep[]): number {
  if (steps[stepIndex]?.name === step) {
    return stepIndex
  }
  const named = steps.flatMap(({ name }, index) => (name === step ? [index] : []))
  return named.length === 1 ? named[0] : -1
}

const at = (steps: WorkflowStep[], index: number) => ({
  step: steps[index]?.name ?? null,
  stepIndex: index,
  personStep: steps[index]?.kind === 'person'
})

const reached = (steps: WorkflowStep[], index: number, verb = 'Reached') => ({
  type: 'step.reached',
  data: {
    text: steps[index]
      ? `${verb} step ${steps[index].name} (${index + 1} of ${steps.length})`
      : 'Every step is finished',
    step: steps[index]?.name ?? null
  }
})

/** The first position of a ticket that has none. */
export const firstMove = (
  { workflowName }: Ticket,
  steps: WorkflowStep[],
  index: number,
  reopens: number,
  now: Date
): Move => ({
  position: {
    workflow: workflowName ?? '',
    ...at(steps, index),
    round: 1,
    returns: 0,
    note: null,
    reopens,
    revision: 1,
    tested: null,
    merged: null,
    mergesFrom: now.toISOString()
  },
  events: [reached(steps, index)]
})

/** On to the step at `index`, or to the end. The note was for the step that is now finished. */
export const moveOn = (position: Position, steps: WorkflowStep[], index: number): Move => ({
  position: { ...position, ...at(steps, index), note: null, revision: position.revision + 1 },
  events: [reached(steps, index)]
})

/** Past a step that this ticket does not need. */
export function skipStep(
  position: Position,
  steps: WorkflowStep[],
  index: number,
  why: string
): Move {
  const on = moveOn(position, steps, index + 1)
  const { name } = steps[index]
  const event = { type: 'step.skipped', data: { text: `Skipped ${name}: ${why}`, step: name } }
  return { ...on, events: [event, ...on.events] }
}

/** Past the merge step, wherever the ticket was. */
export function moveMerged(position: Position, steps: WorkflowStep[], merged: Merged): Move {
  const { position: next, events } = moveOn(position, steps, mergeStepAt(steps) + 1)
  const text = `Pull request #${merged.number} was merged`
  const event = { type: 'step.merged', data: { text, pullRequest: merged.number } }
  return { position: { ...next, merged }, events: [event, ...events] }
}

const short = (commit: string) => commit.slice(0, 12)

/**
 * Back to the step whose PASS a later commit made out of date; null when that step is gone. Not a
 * return: nothing was wrong with the work.
 */
export function moveToRetest(
  position: Position,
  steps: WorkflowStep[],
  index: number,
  head: string,
  now: Date
): Move | null {
  const { tested } = position
  const target = steps.findIndex(({ name, verdict }) => verdict && name === tested?.step)
  if (!tested || target === -1 || target >= index) {
    return null
  }
  const { name } = steps[index]
  return {
    position: {
      ...position,
      ...at(steps, target),
      ...undone(position, steps, index, target, now),
      round: position.round + 1,
      note: { from: 'commits', step: name, text: null },
      revision: position.revision + 1
    },
    events: [
      {
        type: 'step.outdated',
        data: {
          text: `Went back from ${name} to ${tested.step}, because the pull request got commit ${short(head)} after the PASS. This does not count as a return`,
          step: name,
          returnsTo: tested.step,
          commit: head
        }
      }
    ]
  }
}

/** Null when the ticket has used up its returns, or the step has none. */
export function moveBack(
  position: Position,
  steps: WorkflowStep[],
  index: number,
  note: StepNote,
  now: Date,
  /** Reads after the step's name. */
  why = note.from === 'person' ? 'was rejected' : 'reported FAIL',
  data: Record<string, unknown> = {}
): Move | null {
  const { name, returnsTo } = steps[index]
  const target = steps.findIndex((step) => step.name === returnsTo)
  if (!returnsTo || target === -1 || target >= index || position.returns >= MAX_RETURNS) {
    return null
  }
  const returns = position.returns + 1
  return {
    position: {
      ...position,
      ...at(steps, target),
      ...undone(position, steps, index, target, now),
      round: position.round + 1,
      returns,
      note,
      revision: position.revision + 1
    },
    events: [
      {
        type: 'step.returned',
        data: {
          text: `Went back from ${name} to ${returnsTo}, because ${name} ${why} (return ${returns} of ${MAX_RETURNS})`,
          step: name,
          returnsTo,
          returns,
          ...data
        }
      }
    ]
  }
}

/** Times a person put the ticket back to work; only the owner's give it new returns. */
export const personResumes = (history: TicketEvent[]): TicketEvent[] =>
  history.filter(({ type, author, data: { changes } }) => {
    const status =
      typeof changes === 'object' && changes !== null && 'status' in changes && changes.status
    return (
      type === 'ticket.updated' &&
      author.kind === 'person' &&
      (status === 'open' || status === 'needs-approval')
    )
  })

/** Where a new run of the ticket picks up, or why it cannot. A null move means nothing changed. */
export function resumeMove(
  position: Position,
  { workflowName }: Ticket,
  steps: WorkflowStep[],
  resumes: TicketEvent[],
  now: Date
): { index: number; move: Move | null } | { lostGate: string } {
  const since = resumes.slice(position.reopens)
  const reopened = since.length > 0
  const byOwner = since.some(({ author }) => author.role === 'owner')
  const sameFlow = position.workflow === (workflowName ?? '')
  const found = position.step !== null && sameFlow ? placeOf(position, steps) : -1
  const lostGate = position.personStep && steps[found]?.kind !== 'person'
  if (lostGate && !reopened) {
    return {
      lostGate: `The ticket waits for the owner at ${position.step}, but its workflow no longer has that step`
    }
  }
  const startOver = found === -1 || lostGate
  if (!reopened && !startOver) {
    return { index: found, move: null }
  }
  const index = startOver ? 0 : found
  return {
    index,
    move: {
      position: {
        ...position,
        workflow: workflowName ?? '',
        ...at(steps, index),
        ...(startOver ? { tested: null, ...newRoundOfMerges(position, now) } : {}),
        round: position.round + 1,
        returns: byOwner || position.step === null ? 0 : position.returns,
        note: startOver ? null : position.note,
        reopens: resumes.length,
        revision: position.revision + 1
      },
      events: [reached(steps, index, startOver ? 'Started again at' : 'Continued at')]
    }
  }
}
