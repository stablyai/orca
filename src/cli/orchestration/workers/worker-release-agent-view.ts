import {
  formatAgentFieldsText,
  type OrchestrationAgentView,
  type OrchestrationFailure
} from '../agent-view'
import type { WorkerReleaseReceipt } from './worker-output'
import type {
  HelperStopOutcome,
  WorkerStopReceipt
} from '../../../shared/orchestration/workers/orchestration-worker-stop-receipt'

type WorkerReleaseFields = {
  dispatchId: string
  state: string
  reason?: string
  processAction: string
  archive?: string
  lastError?: string
  next?: string
}

export const WORKER_RELEASE_VIEW: OrchestrationAgentView<
  WorkerReleaseReceipt,
  WorkerReleaseFields
> = {
  fields: (value) => ({
    dispatchId: value.dispatchId,
    state: value.state,
    reason: value.reason,
    processAction: value.processAction,
    archive: value.archive?.source
      ? `${value.archive.source} [${value.archive.status ?? 'unknown'}]`
      : undefined,
    lastError: value.lastError,
    next: value.recovery
  }),
  // Retained, pending, and already-released are settled outcomes; only release_unknown fails.
  failure: (value) =>
    value.state === 'release_unknown'
      ? {
          code: 'release_unknown',
          message: value.lastError ?? `Release of ${value.dispatchId} is unconfirmed.`
        }
      : undefined
}

export type WorkerAbandonReceipt = {
  dispatchId: string
  state: string
  warning: string
  residualResources?: unknown[]
} & Record<string, unknown>

/** The start's effects an abandon leaves in place, one word each: `terminal:term_1(setup)`. */
function describeRetainedResource(effect: unknown): string {
  if (typeof effect !== 'object' || effect === null) {
    return String(effect)
  }
  const values: Record<string, unknown> = { ...effect }
  const field = (name: string): string | undefined => {
    const value = values[name]
    return typeof value === 'string' && value !== '' ? value : undefined
  }
  const kind = field('kind') ?? 'resource'
  const id = field('id')
  const role = field('role')
  return `${kind}${id ? `:${id}` : ''}${role ? `(${role})` : ''}`
}

// Why: as bare rows the start's effects (`kind=terminal role=setup action=created`) read as a new
// terminal; they are what the start made and the abandon kept. --json keeps them as sent.
export const WORKER_ABANDON_VIEW: OrchestrationAgentView<
  WorkerAbandonReceipt,
  WorkerAbandonReceipt
> = {
  fields: (value) => value,
  text: ({ residualResources, ...value }) =>
    formatAgentFieldsText({
      ...value,
      retainedResources: residualResources?.length
        ? residualResources.map(describeRetainedResource)
        : undefined
    })
}

const HELPER_STOP_TEXT: Record<HelperStopOutcome['outcome'], string> = {
  stopped: 'stopped',
  already_finished: 'already finished',
  kept_open: 'kept open by the user, not stopped',
  starting: 'starting; stopped once its start finishes',
  unconfirmed: 'stop unconfirmed'
}

export function workerStopFailure(value: WorkerStopReceipt): OrchestrationFailure | undefined {
  if (value.state === 'stop_unknown') {
    return {
      code: 'stop_unknown',
      message: value.lastError ?? `Stop of ${value.dispatchId} is unconfirmed.`
    }
  }
  const unconfirmed = value.helpers?.filter((helper) => helper.outcome === 'unconfirmed') ?? []
  const reasons = [
    ...(unconfirmed.length
      ? [
          `Could not confirm that helpers ${unconfirmed.map((helper) => helper.dispatchId).join(', ')} stopped; check worker-show for each.`
        ]
      : []),
    ...(value.helperStopError ? [value.helperStopError] : [])
  ]
  return reasons.length ? { code: 'helper_stop_unknown', message: reasons.join(' ') } : undefined
}

export function formatHelperStops(helpers: HelperStopOutcome[] | undefined): string {
  return (helpers ?? [])
    .map(
      (helper) =>
        `\nHelper ${helper.dispatchId} (started by ${helper.creatorDispatchId}): ${helper.keptOpenBy ? `left running for kept-open ${helper.keptOpenBy}` : HELPER_STOP_TEXT[helper.outcome]}${helper.lastError ? ` (${helper.lastError})` : ''}`
    )
    .join('')
}
