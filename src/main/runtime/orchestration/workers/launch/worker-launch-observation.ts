import { z } from 'zod'
import {
  workerSelection,
  workerSettings
} from '../../../../../shared/orchestration/workers/worker-settings'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { AGENT_TYPE_MAX_LENGTH } from '../../../../../shared/agent-status/contracts/agent-status-field-normalization'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { salvagedOptional } from '../../../../../shared/validation/zod-salvage'

const object = lazyZodSchema(() => z.record(z.string(), z.unknown()))
const selection = lazyZodSchema(() =>
  z.object({
    agent: salvagedOptional('agent', z.string().min(1).max(AGENT_TYPE_MAX_LENGTH).nullable()),
    model: salvagedOptional('model', z.string().nullable()),
    effort: salvagedOptional('effort', z.string().nullable())
  })
)
const launch = lazyZodSchema(() =>
  z.object({
    requested: salvagedOptional('requested', selection),
    effective: salvagedOptional('effective', selection)
  })
)

export function workerLaunchSelections(json: string) {
  const options = workerStartOptions(json)
  const settings = workerSettings(options)
  const parsed = launch.safeParse(options.launch)
  const request = parsed.success ? parsed.data.requested : undefined
  // The compact worker report omits requested values that match the launch.
  const requested = workerSelection(request)
  return {
    requestedAgent: request?.agent ?? undefined,
    requestedModel: requested?.model,
    requestedEffort: requested?.effort,
    launchModel: settings?.configured?.model,
    launchEffort: settings?.configured?.effort,
    admittedModel: settings?.runtime?.model,
    admittedEffort: settings?.runtime?.effort
  }
}

/** Display knowledge is independent of executable launch choices and independently salvageable. */
export function workerLaunchAgent(value: unknown): string | null {
  const parsed = launch.safeParse(value)
  return parsed.success
    ? parsed.data.effective?.agent || parsed.data.requested?.agent || null
    : null
}

export function workerLaunchModel(value: unknown): string | null {
  const parsed = launch.safeParse(value)
  return parsed.success ? parsed.data.effective?.model || null : null
}

export function workerStartOptions(json: string): Record<string, unknown> {
  try {
    return object.parse(JSON.parse(json))
  } catch {
    return {}
  }
}

export function workerStartOptionsAgentValue(value: unknown): string | null {
  const parsed = object.safeParse(value)
  if (!parsed.success) {
    return null
  }
  const options = parsed.data
  return workerLaunchAgent(options.launch) || (isTuiAgent(options.agent) ? options.agent : null)
}

export function workerStartOptionsAgent(json: string): string | null {
  return workerStartOptionsAgentValue(workerStartOptions(json))
}

/** Enrich the existing launch concept without rewriting the person's selector or preferences. */
export function mergeWorkerLaunchObservation(json: string, observation: unknown): string {
  let options: Record<string, unknown>
  try {
    options = object.parse(JSON.parse(json))
  } catch {
    return json
  }
  const decoded = launch.safeParse(observation)
  if (!decoded.success) {
    return json
  }
  const saved = object.safeParse(options.launch)
  const previous = saved.success ? saved.data : {}
  const requested = object.safeParse(previous.requested)
  const requestedFields = requested.success ? requested.data : {}
  const requestedAgent = selection.safeParse(requestedFields)
  const acquired = decoded.data.requested?.agent
  const effective = decoded.data.effective
  const priorEffective = object.safeParse(previous.effective)
  const effectiveBefore = priorEffective.success ? priorEffective.data : {}
  const effectiveFields = effective
    ? Object.fromEntries(
        Object.entries(effective).filter(
          ([key, value]) => value !== undefined && (value !== null || effectiveBefore[key] == null)
        )
      )
    : {}
  return JSON.stringify({
    ...options,
    launch: {
      ...previous,
      ...(acquired && !(requestedAgent.success && requestedAgent.data.agent)
        ? { requested: { ...requestedFields, agent: acquired } }
        : {}),
      ...(Object.keys(effectiveFields).length
        ? {
            effective: {
              ...effectiveBefore,
              ...effectiveFields
            }
          }
        : {})
    }
  })
}

export function logWorkerLaunchObservationFailure(error: unknown): void {
  try {
    console.warn('[orchestration] worker launch observation failed', error)
  } catch {
    // Display bookkeeping cannot change a user's action.
  }
}

export function recordWorkerLaunchObservation(
  db: OrchestrationDb,
  dispatchId: string,
  observation: unknown
): void {
  try {
    db.workerDispatches.mergeWorkerStartOptions(dispatchId, (json) =>
      mergeWorkerLaunchObservation(json, observation)
    )
  } catch (error) {
    logWorkerLaunchObservationFailure(error)
  }
}
