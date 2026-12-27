import { z } from 'zod'
import { lazyZodSchema } from '../../../../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { WorkerDispatchRow } from '../../../../../../orchestration/db/orchestration-records'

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
            effort: z.string().nullish()
          })
          .nullish(),
        effective: z
          .looseObject({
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
  hadCopilotContext?: true
  model?: string
  effort?: string
  effective?: { model?: string; effort?: string }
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
    ...(requested?.copilotContext === 'default' || requested?.copilotContext === 'long_context'
      ? { hadCopilotContext: true as const }
      : {}),
    model: nonEmptyOption(requested?.model),
    effort: nonEmptyOption(requested?.effort),
    effective: {
      model: nonEmptyOption(effective?.model),
      effort: nonEmptyOption(effective?.effort)
    },
    resolvedWorktreeId: nonEmptyOption(parsed.data.resolvedWorktreeId)
  }
}

// A stop or process exit replaces the stage, even when the agent was still awaiting its brief.
function endedBeforeBrief(worker: WorkerDispatchRow): boolean {
  if (worker.state === 'failed' && worker.stage !== 'process_exited') {
    return worker.stage !== 'settled'
  }
  if (worker.state !== 'stopped' && worker.stage !== 'process_exited') {
    return false
  }
  try {
    const effects: unknown = JSON.parse(worker.effects)
    return Array.isArray(effects) && !effects.some((effect) => effect?.kind === 'dispatch_input')
  } catch {
    return false
  }
}

/** Follow only unsuccessful starts. An attempt that took the brief used its own context. */
export function hadCopilotContextForFreshStart(
  db: OrchestrationDb,
  worker: WorkerDispatchRow,
  options: RecordedWorkerLaunchOptions
): true | undefined {
  const seen = new Set<string>()
  while (options.agent === 'copilot' && !seen.has(worker.dispatch_id)) {
    if (options.hadCopilotContext || !endedBeforeBrief(worker)) {
      return options.hadCopilotContext
    }
    seen.add(worker.dispatch_id)
    const dispatch = db.dispatches.getDispatchContextById(worker.dispatch_id)
    const priorId = dispatch?.follow_up_of_dispatch_id ?? dispatch?.retry_of_dispatch_id
    const prior = priorId && db.workerDispatches.getWorkerDispatch(priorId)
    if (!prior) {
      break
    }
    worker = prior
    options = parseRecordedWorkerLaunchOptions(prior.start_options)
  }
  return undefined
}

/** A follow-up keeps its chat's options without requesting them; a first Dispatch's are only defaults. */
export function parseRetriedWorkerLaunchOptions(
  raw: string,
  dispatch: { follow_up_of_dispatch_id: string | null }
): RecordedWorkerLaunchOptions {
  const prior = parseRecordedWorkerLaunchOptions(raw)
  const requestedNothing = !prior.model && !prior.effort
  // A launch refuses an effort without its model.
  return dispatch.follow_up_of_dispatch_id && requestedNothing && prior.effective?.model
    ? { ...prior, ...prior.effective }
    : prior
}
