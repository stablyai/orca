import { qoderCnModelKey } from '#shared/agent-session/options/model-catalog/qoder-cn-model-key'
import type { AcpDialect } from './acp-dialect'

// `--list-models` names a built-in model only by its display name; the chat server accepts its key,
// listed as `<name>[ (default)]`. A name several models share stays unresolved.
export const QODER_ACP_DIALECT: AcpDialect = {
  // Qoder disables AskUserQuestion unless initialize advertises form elicitation.
  clientCapabilities: { elicitation: { form: {} } },
  unlistedChatModel: (value, listed) => {
    const model = qoderCnModelKey(value, listed)
    return model ? { model, fastMode: 'false', thinking: 'false' } : null
  },
  listedSelection: (saved, listed) => {
    if (!saved.model || listed.some(({ id }) => id === saved.model)) {
      return null
    }
    const model = qoderCnModelKey(saved.model, listed)
    return model ? { ...saved, model } : null
  }
}
