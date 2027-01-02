import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { PI_THINKING_LEVELS } from '#shared/agent-session/options/reconciliation/structured-agent-session-effective-effort'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import { isPiModelOptionId } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import { piRpcModelSchema, type PiRpcModel } from './rpc-model-schema'

export type PiRpcRequester = {
  request(
    command: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number | null }
  ): Promise<unknown>
}

export const modelSchema = lazyZodSchema(() =>
  piRpcModelSchema.safeExtend({
    provider: z.string().min(1),
    id: z.string().min(1),
    thinkingLevelMap: z.record(z.string(), z.string().nullable()).optional()
  })
)
const modelsSchema = lazyZodSchema(() => z.object({ models: z.array(modelSchema) }))

export function piModelOptionId(provider: string, modelId: string): string {
  if (!provider || !modelId || provider.includes('/')) {
    throw new Error('Pi model requires an explicit provider and model ID')
  }
  return `${provider}/${modelId}`
}

export function parsePiModelOptionId(value: string): { provider: string; modelId: string } {
  if (!isPiModelOptionId(value)) {
    throw new Error('Pi model requires an explicit provider and model ID')
  }
  const slash = value.indexOf('/')
  return { provider: value.slice(0, slash), modelId: value.slice(slash + 1) }
}

/** Where a model is served and how it bills, short enough for a picker row. */
export function piRpcModelDetail(model: PiRpcModel): string | undefined {
  const channels = [
    ...new Set((model.providers ?? []).flatMap(({ name }) => (name?.trim() ? [name.trim()] : [])))
  ]
  // The lab names a source only when no channel does; gateway rows name their route.
  const source = channels.length ? channels.join(', ') : model.lab?.trim()
  const detail = [source, model.creditPool?.trim()].filter(Boolean).join(' · ')
  return detail || undefined
}

/** Native inventory projection shared by running chats and the pre-session catalog. */
export async function readPiRpcModelOptions(
  rpc: PiRpcRequester,
  options?: { timeoutMs?: number | null }
): Promise<AgentSessionOptionsResult['models']> {
  const models = modelsSchema.parse(
    await rpc.request('get_available_models', undefined, options)
  ).models
  return models.map((model) => {
    const id = piModelOptionId(model.provider, model.id)
    const detail = piRpcModelDetail(model)
    const efforts =
      model.reasoning !== true
        ? []
        : PI_THINKING_LEVELS.filter((level) => {
            const mapped = model.thinkingLevelMap?.[level]
            return (
              mapped !== null && ((level !== 'xhigh' && level !== 'max') || mapped !== undefined)
            )
          }).map((level) => ({ value: level, label: level }))
    return {
      id,
      label: model.name || id,
      ...(detail ? { detail } : {}),
      isDefault: false,
      efforts
    }
  })
}
