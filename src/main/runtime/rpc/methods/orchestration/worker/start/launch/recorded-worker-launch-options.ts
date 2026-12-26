import { z } from 'zod'
import { lazyZodSchema } from '../../../../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { OrchestrationWorkerLaunchReceipt } from './worker-launch-preferences'

const RecordedStartOptions = lazyZodSchema(() =>
  z.looseObject({
    agent: z.string().nullish(),
    resolvedWorktreeId: z.string().nullish(),
    launch: z
      .looseObject({
        requested: z
          .looseObject({
            agent: z.string().nullish(),
            model: z.string().nullish(),
            effort: z.string().nullish(),
            ownerEffort: z.literal(true).optional().catch(undefined)
          })
          .nullish(),
        effective: z
          .looseObject({
            agent: z.string().nullish(),
            model: z.string().nullish(),
            effort: z.string().nullish()
          })
          .nullish()
      })
      .nullish()
  })
)

export type RecordedWorkerLaunchOptions = {
  agent?: string
  requestedAgent?: string
  model?: string
  effort?: string
  ownerEffort?: true
  effective?: { agent?: string; model?: string; effort?: string }
  resolvedWorktreeId?: string
}

const nonEmptyOption = (value: string | null | undefined): string | undefined =>
  value?.trim() || undefined

export function parseRecordedWorkerLaunchOptions(raw: string): RecordedWorkerLaunchOptions {
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch {
    return {}
  }
  const parsed = RecordedStartOptions.safeParse(decoded)
  if (!parsed.success) {
    return {}
  }
  const requested = parsed.data.launch?.requested
  const effective = parsed.data.launch?.effective
  const requestedAgent = nonEmptyOption(requested?.agent)
  return {
    agent: nonEmptyOption(parsed.data.agent) ?? requestedAgent,
    requestedAgent,
    model: nonEmptyOption(requested?.model),
    effort: nonEmptyOption(requested?.effort),
    ...(requested?.ownerEffort ? { ownerEffort: true } : {}),
    effective: {
      agent: nonEmptyOption(effective?.agent),
      model: nonEmptyOption(effective?.model),
      effort: nonEmptyOption(effective?.effort)
    },
    resolvedWorktreeId: nonEmptyOption(parsed.data.resolvedWorktreeId)
  }
}

/** A follow-up that launches nothing runs at its chat's effort: kept as the owner's choice when the
 *  Dispatch it follows says so, for its own retry. */
export function withFollowedOwnerEffort(
  db: Pick<OrchestrationDb, 'workerDispatches'>,
  receipt: OrchestrationWorkerLaunchReceipt,
  followed: string | undefined
): OrchestrationWorkerLaunchReceipt {
  const prior = followed && db.workerDispatches.getWorkerDispatch(followed)?.start_options
  // An unreadable terminal's effort can't be retried, so it carries no claim about it.
  return prior &&
    receipt.effectiveSource !== 'unavailable' &&
    parseRecordedWorkerLaunchOptions(prior).ownerEffort
    ? { ...receipt, requested: { ...receipt.requested, ownerEffort: true } }
    : receipt
}

/** A follow-up keeps its chat's options without requesting them, and one into an open chat names its
 *  agent only there; a first Dispatch's are only defaults. */
export function parseRetriedWorkerLaunchOptions(
  raw: string,
  dispatch: { follow_up_of_dispatch_id: string | null }
): RecordedWorkerLaunchOptions {
  const prior = parseRecordedWorkerLaunchOptions(raw)
  const requestedNothing = !prior.model && !prior.effort
  // A launch refuses an effort without its model.
  return dispatch.follow_up_of_dispatch_id && requestedNothing && prior.effective?.model
    ? { ...prior, ...prior.effective, agent: prior.agent ?? prior.effective.agent }
    : prior
}
