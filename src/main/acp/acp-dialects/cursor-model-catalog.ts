import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { SessionConfigOptionSchema } from '../generated/acp-protocol.generated'
import { acpContextWindowSelect, acpListedContextWindows } from '../options/acp-context-window'
import { acpEffortOption, acpSelectChoices } from '../options/acp-select-choices'

export const CURSOR_CONTEXT_WINDOW_CONFIG_ID = 'context'

const listReplySchema = lazyZodSchema(() =>
  z.object({
    models: z
      .array(
        z.object({
          value: z.string(),
          name: z.string(),
          configOptions: z.array(z.unknown()).nullish()
        })
      )
      .min(1)
  })
)

/** Lists every model with its own effort levels, Fast support and sizes, before any session exists. */
export async function readCursorModelCatalog(connection: {
  requestSessionFreeExtension(method: string, params: unknown): Promise<unknown>
}): Promise<AgentSessionModelOption[]> {
  const reply = listReplySchema.safeParse(
    await connection.requestSessionFreeExtension('cursor/list_available_models', {})
  )
  if (!reply.success) {
    throw new Error('cursor did not list its models')
  }
  return reply.data.models.map((model) => {
    const options = (model.configOptions ?? []).flatMap(
      (raw) => SessionConfigOptionSchema.safeParse(raw).data ?? []
    )
    const effort = acpEffortOption(options)
    const fast = options.find((option) => option.id === 'fast')
    return {
      id: model.value,
      label: model.name,
      // currentValue is each model's own default, never the account's saved choice.
      isDefault: false,
      efforts: effort
        ? acpSelectChoices(effort).map((choice) => ({ value: choice.value, label: choice.name }))
        : [],
      ...(effort ? { defaultEffort: effort.currentValue } : {}),
      supportsFastMode: fast !== undefined,
      ...(fast?.type === 'select' ? { defaultFastMode: fast.currentValue === 'true' } : {}),
      ...acpListedContextWindows(
        acpContextWindowSelect({ contextWindowConfigId: CURSOR_CONTEXT_WINDOW_CONFIG_ID }, options)
      )
    }
  })
}
