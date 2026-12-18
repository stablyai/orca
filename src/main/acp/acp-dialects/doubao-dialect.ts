import { acpErrorDataWords, type AcpAgentError } from '../transport/acp-errors'
import type { AcpDialect, AcpListedChatModel } from './acp-dialect'

const DOUBAO_AUTH_PATTERN =
  /not signed in|not logged in|please login|doubao login|unauthorized|authentication required|invalid token/i

function doubaoErrorMessage(error: AcpAgentError): string {
  return [error.message, acpErrorDataWords(error.data)].filter(Boolean).join(': ')
}

/** Resolves a unique Doubao display name (accepted by `doubao --model`) to its ACP model id. */
export function resolveDoubaoUnlistedChatModel(
  value: string,
  listed: readonly { readonly id: string; readonly label: string }[]
): AcpListedChatModel | null {
  if (listed.some((entry) => entry.id === value)) {
    return null
  }
  const byLabel = listed.filter((entry) => entry.label === value)
  return byLabel.length === 1
    ? { model: byLabel[0].id, fastMode: 'false', thinking: 'false' }
    : null
}

export const DOUBAO_ACP_DIALECT: AcpDialect = {
  // Doubao 2.40+ exposes `_permissions` (`ask_always` / `ask_risky` / `always_allow`) as a select config option.
  permissionConfig: { category: 'permissions', defaultId: '_permissions' },
  unlistedChatModel: resolveDoubaoUnlistedChatModel,
  reopenRefusedKeepSession: (error) => error.code === -32901,
  authenticationRequired: (error) => DOUBAO_AUTH_PATTERN.test(doubaoErrorMessage(error))
}
