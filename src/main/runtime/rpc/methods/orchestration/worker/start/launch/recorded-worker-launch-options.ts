import { z } from 'zod'
import { lazyZodSchema } from '../../../../../../../../shared/schema/lazy-zod-schema'

const RecordedStartOptions = lazyZodSchema(() => {
  const selection = z.looseObject({
    agent: z.string().nullish(),
    model: z.string().nullish(),
    effort: z.string().nullish()
  })
  return z.looseObject({
    agent: z.string().nullish(),
    resolvedWorktreeId: z.string().nullish(),
    launch: z
      .looseObject({
        requested: selection.nullish(),
        effective: selection.nullish()
      })
      .nullish()
  })
})

export type RecordedWorkerLaunchOptions = {
  agent?: string
  requestedAgent?: string
  model?: string
  effort?: string
  effectiveEffort?: string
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
  const model = nonEmptyOption(requested?.model)
  const effort = nonEmptyOption(requested?.effort)
  const effectiveEffort =
    !model && !effort && !nonEmptyOption(effective?.model)
      ? nonEmptyOption(effective?.effort)
      : undefined
  return {
    agent: nonEmptyOption(parsed.data.agent) ?? requestedAgent,
    requestedAgent,
    model,
    effort,
    effectiveEffort,
    resolvedWorktreeId: nonEmptyOption(parsed.data.resolvedWorktreeId)
  }
}
