import type { AgentSessionFastModeSupport } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionOptionsResult } from '../../../../shared/agent-session/options/protocol/agent-session-options-result'
import { ULTRACODE_EFFORT } from '../../../../shared/native-chat/input/session-options/native-chat-effort-levels'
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

function wireClaudeModel(entry: ListedModel, ultracodeAtAnyLevel: boolean): WireClaudeModel {
  return {
    id: entry.id,
    ...(entry.resolvedModel ? { resolvedModel: entry.resolvedModel } : {}),
    ...(entry.effortsKnown === false ? { effortsKnown: false as const } : {}),
    label: entry.label,
    ...(entry.description ? { description: entry.description } : {}),
    isDefault: entry.isDefault,
    efforts: entry.efforts,
    ...(entry.efforts.some(({ value }) => value === 'xhigh')
      ? {
          chatEfforts: [{ value: ULTRACODE_EFFORT, label: 'Ultracode' }],
          ...(ultracodeAtAnyLevel ? { ultracodeAtAnyLevel: true as const } : {})
        }
      : {}),
    ...(entry.declaredDefaultEffort !== undefined
      ? { declaredDefaultEffort: entry.declaredDefaultEffort }
      : {}),
    ...(entry.supportsFastMode !== undefined ? { supportsFastMode: entry.supportsFastMode } : {}),
    ...(entry.supportsAutoMode !== undefined ? { supportsAutoMode: entry.supportsAutoMode } : {})
  }
}

/** `ultracodeAtAnyLevel` only when the CLI that will run is known to keep the level under Ultracode. */
export function wireClaudeModels(
  models: readonly ListedModel[],
  ultracodeAtAnyLevel = false
): WireClaudeModel[] {
  return models.map((model) => wireClaudeModel(model, ultracodeAtAnyLevel))
}
