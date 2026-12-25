import type { AcpDialect } from './acp-dialect'

function resolveQoderCnDisplayModelId(
  value: string,
  listed: readonly { id: string; label?: string }[]
): string | null {
  const named = listed.filter((model) => model.label?.replace(/ \(default\)$/, '') === value)
  return named.length === 1 ? named[0].id : null
}

// Legacy saved selections may store a built-in model's display name instead of its ACP key,
// listed as `<name>[ (default)]`. A name several models share stays unresolved.
export const QODER_CN_ACP_DIALECT: AcpDialect = {
  probesModelEfforts: 'on-demand',
  // Qoder disables AskUserQuestion unless initialize advertises form elicitation.
  clientCapabilities: { elicitation: { form: {} } },
  unlistedChatModel: (value, listed) => {
    const model = resolveQoderCnDisplayModelId(value, listed)
    return model ? { model, fastMode: 'false', thinking: 'false' } : null
  },
  listedSelection: (options, listed) => {
    const model = options.model
    if (!model || listed.length === 0 || listed.some((entry) => entry.id === model)) {
      return null
    }
    const resolved = resolveQoderCnDisplayModelId(model, listed)
    return resolved ? { ...options, model: resolved } : null
  }
}
