import { z } from 'zod'
import { lazyZodSchema } from '../../../../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { WorkerFollowUp } from '../../follow-up/worker-follow-up-placement'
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

/** A follow-up that launches nothing runs at its chat's effort: kept as the owner's choice, for its own
 *  retry, while that is still the effort the Dispatch it follows had as one. */
export function withFollowedOwnerEffort(
  db: Pick<OrchestrationDb, 'workerDispatches'>,
  receipt: OrchestrationWorkerLaunchReceipt,
  followUp: Pick<WorkerFollowUp, 'of' | 'chatEffort'> | undefined
): OrchestrationWorkerLaunchReceipt {
  const followed = followUp && db.workerDispatches.getWorkerDispatch(followUp.of)
  const prior = followed && parseRecordedWorkerLaunchOptions(followed.start_options)
  // A reused session's receipt reads its effort; a chat still to be reopened has it on the follow-up.
  const running = receipt.effectiveSource ? receipt.effective?.effort : followUp?.chatEffort
  return prior?.ownerEffort && running && running === (prior.effort ?? prior.effective?.effort)
    ? { ...receipt, requested: { ...receipt.requested, ownerEffort: true } }
    : receipt
}

/** A follow-up keeps its chat's options without requesting them; a first Dispatch's are only defaults. */
export function parseRetriedWorkerLaunchOptions(
  raw: string,
  dispatch: { follow_up_of_dispatch_id: string | null },
  underEffortRange: boolean
): RecordedWorkerLaunchOptions {
  const prior = parseRecordedWorkerLaunchOptions(raw)
  if (!dispatch.follow_up_of_dispatch_id) {
    return prior
  }
  const agent = prior.agent ?? prior.effective?.agent
  const requestedNothing = !prior.model && !prior.effort
  // A launch refuses an effort without its model, except under a bot's effort range.
  const { effective } = prior
  const keeps = effective?.model || (underEffortRange && effective?.effort)
  return requestedNothing && keeps
    ? { ...prior, agent, model: effective.model, effort: effective.effort }
    : agent !== prior.agent
      ? { ...prior, agent }
      : prior
}
