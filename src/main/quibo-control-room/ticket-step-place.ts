export type StepEvent = { type: string; data: Record<string, unknown>; createdAt: string }
type Step = { name: string; kind?: string }

const FINISHED = Symbol('finished')
type Place = string | typeof FINISHED | null

const nameIn = (value: unknown): string | null => (typeof value === 'string' ? value : null)

function changesWorkflow({ type, data: { changes } }: StepEvent): boolean {
  return (
    type === 'ticket.updated' &&
    typeof changes === 'object' &&
    changes !== null &&
    'workflowName' in changes
  )
}

/** Only workflows with step kinds record every move. */
function recordedPlace(events: readonly StepEvent[]): Place {
  let place: Place = null
  for (const event of events) {
    const { type, data } = event
    if (type === 'step.reached') {
      place = data.step === null ? FINISHED : nameIn(data.step)
    } else if (type === 'step.returned' || type === 'step.outdated') {
      place = nameIn(data.returnsTo)
    } else if (changesWorkflow(event)) {
      place = null
    }
  }
  return place
}

/** Other workflows say where they are only while they wait for an approval. */
function approvalPlace(events: readonly StepEvent[]): Place {
  let place: Place = null
  for (const event of events) {
    const { type, data } = event
    if (type === 'approval.requested') {
      place = nameIn(data.step)
    } else if (
      (type === 'approval.decided' && data.decision === 'approved') ||
      changesWorkflow(event)
    ) {
      place = null
    }
  }
  return place
}

/** The index of the ticket's current step, `steps.length` once all are finished, or null when unknown. */
export function ticketStepPlace(
  steps: readonly Step[],
  events: readonly StepEvent[]
): number | null {
  const place = steps.some(({ kind }) => kind) ? recordedPlace(events) : approvalPlace(events)
  if (place === FINISHED) {
    return steps.length
  }
  const named = steps.flatMap(({ name }, index) => (name === place ? [index] : []))
  return named.length === 1 ? named[0] : null
}
