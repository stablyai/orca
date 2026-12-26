import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { structuralValuesEqual } from '../../../../../../shared/collections/structural-value-equality'
import { reuseEqualCatalogRows } from '@/lib/catalog-reconciliation/catalog-row-reconciliation'

// Freeze the shared sentinel so one consumer cannot mutate every panel's initial rows.
export const EMPTY_AI_VAULT_SESSIONS: readonly AiVaultSession[] = Object.freeze([])

// IPC clones defeat reference equality and scannedAt changes on TTL misses; reuse structural identity to preserve row memos.
export function reuseAiVaultListResult(
  current: AiVaultListResult | null,
  incoming: AiVaultListResult
): AiVaultListResult {
  if (current === incoming) {
    return current
  }
  if (!current) {
    return incoming
  }
  const sessions = reuseEqualCatalogRows(current.sessions, incoming.sessions)
  const issues = structuralValuesEqual(current.issues, incoming.issues)
    ? current.issues
    : incoming.issues
  if (
    sessions === current.sessions &&
    issues === current.issues &&
    current.cancelled === incoming.cancelled &&
    current.hiddenRowCount === incoming.hiddenRowCount &&
    current.scanId === incoming.scanId &&
    current.wslReaderPreparing === incoming.wslReaderPreparing &&
    (current.scannedAt === '') === (incoming.scannedAt === '')
  ) {
    return current
  }
  if (sessions === incoming.sessions && issues === incoming.issues) {
    return incoming
  }
  return { ...incoming, sessions, issues }
}
