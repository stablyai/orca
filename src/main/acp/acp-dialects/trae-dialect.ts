import type { AcpDialect } from './acp-dialect'
import { acpErrorDataWords } from '../transport/acp-errors'
import { projectTraeHistoryFrame } from '../../trae/trae-history-projection'
import { traeAsyncTaskNotification } from './trae-async-tasks'

const EFFORT_LEVELS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const PROMPT_BUSY_MESSAGE = 'an ACP prompt is already in progress'

const TRAE_MODEL_VARIANT: NonNullable<AcpDialect['modelVariant']> = {
  parse(modelId) {
    const parts = modelId.split('/')
    if (parts.length === 3 && parts[1] === 'max' && EFFORT_LEVELS.has(parts[2]!)) {
      return { model: parts[0]!, max: true, effort: parts[2] }
    }
    if (parts.length === 2 && parts[1] === 'max') {
      return { model: parts[0]!, max: true }
    }
    if (parts.length === 2 && EFFORT_LEVELS.has(parts[1]!)) {
      return { model: parts[0]!, max: false, effort: parts[1] }
    }
    return parts.length === 1 ? { model: modelId, max: false } : null
  },
  compose(model, max, effort) {
    const base = max ? `${model}/max` : model
    return effort ? `${base}/${effort}` : base
  }
}

export const TRAE_ACP_DIALECT: AcpDialect = {
  processScopedMessageIds: true,
  clientCapabilities: {
    elicitation: { form: {} },
    _meta: { jetbrains: { air: { version: 1, capabilities: ['asyncTasks'] } } }
  },
  notification: traeAsyncTaskNotification,
  sessionlessRequests: ['elicitation/create'],
  promptBusy: (error) =>
    error.message === PROMPT_BUSY_MESSAGE || acpErrorDataWords(error.data) === PROMPT_BUSY_MESSAGE,
  interactionModes: { default: 'default', plan: 'plan' },
  modelVariant: TRAE_MODEL_VARIANT,
  listedSelection: (saved, listed) => {
    const parsed = saved.model ? TRAE_MODEL_VARIANT.parse(saved.model) : null
    const row = parsed ? (parsed.max ? `${parsed.model}/max` : parsed.model) : null
    return row && listed.some((model) => model.id === row)
      ? {
          ...saved,
          model: row,
          ...(parsed?.effort !== undefined && saved.effort === undefined
            ? { effort: parsed.effort }
            : {})
        }
      : null
  },
  historyProjection: projectTraeHistoryFrame,
  historyStartsWithAssistant: true
}
