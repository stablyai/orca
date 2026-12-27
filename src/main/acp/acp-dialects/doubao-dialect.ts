import type { AcpDialect } from './acp-dialect'
import { acpErrorDataWords, type AcpAgentError } from '../transport/acp-errors'

// Doubao says `Authentication required: Run doubao login…` over ACP (checked live on 2.42.1) and
// `login_required: 当前未登录…` on its CLI (`doubao auth status` exits 4).
const DOUBAO_LOGIN_PATTERN = /login_required|authentication required|not signed in|未登录/i

function doubaoErrorMessage(error: AcpAgentError): string {
  return [error.message, acpErrorDataWords(error.data)].filter(Boolean).join(': ')
}

export const DOUBAO_ACP_DIALECT: AcpDialect = {
  authenticationRequired: (error) => DOUBAO_LOGIN_PATTERN.test(doubaoErrorMessage(error))
}
