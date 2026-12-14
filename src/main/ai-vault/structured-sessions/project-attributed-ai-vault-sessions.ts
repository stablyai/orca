import type { AiVaultListResult } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { attributeIsolatedClaudeHistory } from './isolated-claude-history-attribution'
import {
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions,
  type StructuredChatOpener
} from './structured-session-ownership'

/** Chat-owned projection, then the account of each terminal transcript only a separate-history account holds. */
export function projectAttributedAiVaultSessions(
  result: AiVaultListResult,
  opensChat: StructuredChatOpener = OPENS_EVERY_STRUCTURED_CHAT,
  listsChatOnce = true
): AiVaultListResult {
  return attributeIsolatedClaudeHistory(
    projectStructuredAiVaultSessions(result, opensChat, listsChatOnce)
  )
}
