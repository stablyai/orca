import { AiVaultSessionRowSchema } from '../../../shared/ai-vault/contracts/ai-vault-list-rows'
import {
  isAiVaultAgent,
  type AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'

export { isAiVaultAgent }

export function isStoredAiVaultSession(value: unknown): value is AiVaultSession {
  const row = AiVaultSessionRowSchema.safeParse(value)
  return row.success && isAiVaultAgent(row.data.agent)
}
