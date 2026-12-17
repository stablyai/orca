import type { AcpDialect } from './acp-dialect'

export const QODER_ACP_DIALECT: AcpDialect = {
  // Qoder disables AskUserQuestion unless initialize advertises form elicitation.
  clientCapabilities: { elicitation: { form: {} } },
  unlistedChatModel: (value, listed) => {
    const named = listed.filter((model) => model.label.replace(/ \(default\)$/, '') === value)
    return named.length === 1 ? { model: named[0].id, fastMode: 'false', thinking: 'false' } : null
  },
  // Qoder files its Reasoning Effort select under category `model`; Orca reads effort choices from `thought_level`.
  normalizeConfigOptions: (options) =>
    options.map((option) =>
      option.id === 'reasoning_effort' && option.category === 'model'
        ? { ...option, category: 'thought_level' }
        : option
    ),
  probesModelEfforts: 'eager'
}
