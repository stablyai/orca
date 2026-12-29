import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import type { SavedThread } from './thread-record'

export function canReopenThread(saved: SavedThread): boolean {
  return Boolean(
    !saved.pendingClose && (saved.chat || (saved.provider && isAiVaultAgent(saved.agent)))
  )
}
