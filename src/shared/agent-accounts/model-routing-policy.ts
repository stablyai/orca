import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const ROUTING_TASKS = ['high-stakes', 'complex', 'routine', 'mechanical'] as const
export type RoutingTask = (typeof ROUTING_TASKS)[number]
export const ROUTING_TASK_LABELS: Record<RoutingTask, string> = {
  'high-stakes': 'High stakes — best approved model',
  complex: 'Complex — strong reasoning',
  routine: 'Routine — reliable and economical',
  mechanical: 'Mechanical — lowest qualifying cost'
}
const ModelRoutingPolicyCoreSchema = lazyZodSchema(() =>
  z
    .object({
      enabled: z.boolean(),
      defaultTask: z.enum(ROUTING_TASKS),
      candidates: z
        .array(
          z
            .object({
              id: z.string().min(1).max(128),
              provider: z.enum(['claude', 'codex', 'gemini']),
              model: z.string().trim().min(1).max(256),
              quality: z.number().int().min(1).max(4),
              relativeCost: z.number().finite().positive().max(10000),
              effort: z.string().trim().max(64).optional(),
              evidence: z.string().trim().min(1).max(1000),
              approved: z.boolean()
            })
            .strict()
        )
        .max(100)
    })
    .strict()
)
export const ModelRoutingPolicySchema = lazyZodSchema(() =>
  ModelRoutingPolicyCoreSchema.extend({ previous: ModelRoutingPolicyCoreSchema.optional() })
)
export const ModelRoutingDecisionsSchema = lazyZodSchema(() =>
  z
    .array(
      z
        .object({
          id: z.string().min(1),
          at: z.number().finite(),
          sessionId: z.string(),
          provider: z.string(),
          task: z.enum(ROUTING_TASKS),
          model: z.string().nullable(),
          reason: z.string()
        })
        .strict()
    )
    .max(100)
)
export type ModelRoutingDecision = z.infer<typeof ModelRoutingDecisionsSchema>[number]
export type ModelRoutingPolicy = z.infer<typeof ModelRoutingPolicySchema>
export type RoutingCandidate = ModelRoutingPolicy['candidates'][number]
export const DEFAULT_MODEL_ROUTING_POLICY: ModelRoutingPolicy = {
  enabled: false,
  defaultTask: 'complex',
  candidates: []
}
export function isRoutingTask(value: unknown): value is RoutingTask {
  return ROUTING_TASKS.some((task) => task === value)
}
export function routingProvider(provider: string): boolean {
  return ['claude', 'codex', 'gemini'].includes(provider)
}

export function chooseRoutingModel(
  policy: ModelRoutingPolicy,
  provider: string,
  task: RoutingTask,
  availableModels: ReadonlySet<string>
): RoutingCandidate | null {
  const floor = { 'high-stakes': 4, complex: 3, routine: 2, mechanical: 1 }[task]
  const candidates = policy.candidates.filter(
    (candidate) =>
      candidate.approved &&
      candidate.evidence.trim() &&
      candidate.provider === provider &&
      candidate.quality >= floor
  )
  const ranked = [...candidates].sort((a, b) =>
    task === 'high-stakes' || task === 'complex'
      ? b.quality - a.quality || a.relativeCost - b.relativeCost || a.model.localeCompare(b.model)
      : a.relativeCost - b.relativeCost || b.quality - a.quality || a.model.localeCompare(b.model)
  )
  // No silent downgrade: high-stakes work waits for its first approved choice.
  return task === 'high-stakes'
    ? ranked[0] && availableModels.has(ranked[0].model)
      ? ranked[0]
      : null
    : (ranked.find((candidate) => availableModels.has(candidate.model)) ?? null)
}
