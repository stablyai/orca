import type { AgentSessionFastModeSupport } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionOptionsResult } from '../../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { ListedModel } from './claude-structured-model-catalog'

export function claudeFastModeSupport(
  models: readonly ListedModel[]
): AgentSessionFastModeSupport | undefined {
  if (!models.some((model) => model.supportsFastMode === true)) {
    return models.length > 0 && models.every((model) => model.supportsFastMode === false)
      ? { supported: false, reason: 'model-not-supported' }
      : undefined
  }
  return { supported: true }
}

export type WireClaudeModel = AgentSessionOptionsResult['models'][number]

function wireClaudeModel(entry: ListedModel): WireClaudeModel {
  return {
    id: entry.id,
    ...(entry.resolvedModel ? { resolvedModel: entry.resolvedModel } : {}),
    ...(entry.effortsKnown === false ? { effortsKnown: false as const } : {}),
    label: entry.label,
    ...(entry.description ? { description: entry.description } : {}),
    isDefault: entry.isDefault,
    efforts: entry.efforts,
    // Older clients offer Ultracode as an effort; current ones show the switch instead.
    ...(entry.efforts.some(({ value }) => value === 'xhigh')
      ? { chatEfforts: [{ value: 'ultracode', label: 'Ultracode' }], supportsUltracode: true }
      : {}),
    ...(entry.declaredDefaultEffort !== undefined
      ? { declaredDefaultEffort: entry.declaredDefaultEffort }
      : {}),
    ...(entry.supportsFastMode !== undefined ? { supportsFastMode: entry.supportsFastMode } : {}),
    ...(entry.supportsAutoMode !== undefined ? { supportsAutoMode: entry.supportsAutoMode } : {})
  }
}

export function wireClaudeModels(models: readonly ListedModel[]): WireClaudeModel[] {
  return models.map(wireClaudeModel)
}

export function claudeModelsWithoutUltracode(
  models: readonly WireClaudeModel[]
): ReadonlySet<string> {
  return new Set(
    models
      .filter((row) => row.effortsKnown !== false && !row.supportsUltracode)
      .flatMap((row) => (row.isDefault ? [row.id, 'default'] : [row.id]))
  )
}
