import { qoderCnModelKey } from '../../../shared/agent-session/options/model-catalog/qoder-cn-model-key'
import type { AcpDialect } from './acp-dialect'

export const QODER_CN_ACP_DIALECT: AcpDialect = {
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
