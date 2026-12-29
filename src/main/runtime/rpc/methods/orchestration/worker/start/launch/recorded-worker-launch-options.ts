import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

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
            agent: z.string().nullish(),
            model: z.string().nullish(),
            effort: z.string().nullish()
          })
          .nullish(),
        routing: z
          .looseObject({
            rewritten: z.boolean().optional(),
            agentRewritten: z.boolean().optional(),
            preferences: z
              .looseObject({
                model: z.string().nullish(),
                effort: z.string().nullish()
              })
              .nullish()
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
  const routing = parsed.data.launch?.routing
  const wasRewritten = routing?.rewritten === true
  const rawRequestedAgent = nonEmptyOption(requested?.agent)
  const postHookAgent = nonEmptyOption(parsed.data.agent) ?? nonEmptyOption(effective?.agent)
  const agent = postHookAgent ?? rawRequestedAgent
  // When a pre-dispatch hook switched agents, requested.agent is the pre-hook agent, not an alias
  // of the running post-hook agent, and requested.model/effort belong to the pre-hook agent.
  const agentSwitched =
    routing?.agentRewritten === true ||
    (wasRewritten && routing?.agentRewritten !== false && rawRequestedAgent !== postHookAgent)
  const requestedAgent = agentSwitched ? undefined : rawRequestedAgent
  const model = wasRewritten
    ? nonEmptyOption(routing?.preferences?.model)
    : nonEmptyOption(requested?.model)
  const effort = wasRewritten
    ? nonEmptyOption(routing?.preferences?.effort)
    : nonEmptyOption(requested?.effort)
  return {
    agent,
    requestedAgent,
    model,
    effort,
    effective: {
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
  const requestedNothing = !prior.model && !prior.effort
  // A launch refuses an effort without its model.
  return dispatch.follow_up_of_dispatch_id && requestedNothing && prior.effective?.model
    ? { ...prior, ...prior.effective }
    : prior
}
