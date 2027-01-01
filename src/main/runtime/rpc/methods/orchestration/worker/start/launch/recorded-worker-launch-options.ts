import { z } from 'zod'
import { lazyZodSchema } from '../../../../../../../../shared/schema/lazy-zod-schema'

const RecordedStartOptions = lazyZodSchema(() =>
  z.looseObject({
    agent: z.string().nullish(),
    resolvedWorktreeId: z.string().nullish(),
    modelFromBotChat: z.boolean().nullish(),
    effortFromBotChat: z.boolean().nullish(),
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
  /** The model came with the bot chat that started it; nobody named it for this worker. */
  modelFromBotChat?: true
  effort?: string
  effortFromBotChat?: true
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
    ...(parsed.data.modelFromBotChat ? { modelFromBotChat: true as const } : {}),
    effort: nonEmptyOption(requested?.effort),
    ...(parsed.data.effortFromBotChat ? { effortFromBotChat: true as const } : {}),
    effective: {
      agent: nonEmptyOption(effective?.agent),
      model: nonEmptyOption(effective?.model),
      effort: nonEmptyOption(effective?.effort)
    },
    resolvedWorktreeId: nonEmptyOption(parsed.data.resolvedWorktreeId)
  }
}

/** A follow-up keeps its chat's options without requesting them; a first Dispatch's are only defaults. */
export function parseRetriedWorkerLaunchOptions(
  raw: string,
  dispatch: { follow_up_of_dispatch_id: string | null }
): RecordedWorkerLaunchOptions {
  const prior = parseRecordedWorkerLaunchOptions(raw)
  if (!dispatch.follow_up_of_dispatch_id) {
    return prior
  }
  const agent = prior.agent ?? prior.effective?.agent
  const requestedNothing = !prior.model && !prior.effort
  // A launch refuses an effort without its model.
  return requestedNothing && prior.effective?.model
    ? { ...prior, agent, model: prior.effective.model, effort: prior.effective.effort }
    : agent !== prior.agent
      ? { ...prior, agent }
      : prior
}
