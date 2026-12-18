import type { AcpDialect } from './acp-dialect'

// `--list-models` names a built-in model only by its display name; the chat server accepts its key,
// listed as `<name>[ (default)]`. A name several models share stays unresolved.
export const QODER_CN_ACP_DIALECT: AcpDialect = {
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
    )
}

// Qoder's Reasoning Effort menu is per model (e.g. DeepSeek-Flash high/max/low/none, Qwen4-Max xhigh/high/low/none),
// so a listing session switches through every model to read each model's own choices.
export const QODER_ACP_DIALECT: AcpDialect = {
  ...QODER_CN_ACP_DIALECT,
  probesModelEfforts: 'eager'
}
