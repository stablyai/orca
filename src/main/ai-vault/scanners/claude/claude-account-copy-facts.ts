import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { asRecord } from '../../parsing/session-record-fields'

// Main-only: account UUIDs must not reach the renderer or RPC clients.
export type ClaudeAccountCopyFacts = {
  claudeForkedFromSessionId?: string
  claudeOwnerAccountUuid?: string
}

export type AiVaultScannedSession = AiVaultSession & ClaudeAccountCopyFacts

export function boundedClaudeAccountCopyId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null
}

/** First `forkedFrom` source and last `session-owner`; returns a new object so clones stay isolated. */
export function nextClaudeAccountCopyFacts(
  facts: ClaudeAccountCopyFacts,
  record: Record<string, unknown>
): ClaudeAccountCopyFacts {
  if (record.type === 'session-owner') {
    const owner = boundedClaudeAccountCopyId(record.accountUuid)
    return owner ? { ...facts, claudeOwnerAccountUuid: owner } : facts
  }
  if (facts.claudeForkedFromSessionId) {
    return facts
  }
  const source = boundedClaudeAccountCopyId(asRecord(record.forkedFrom)?.sessionId)
  return source ? { ...facts, claudeForkedFromSessionId: source } : facts
}

/** Facts from a stored parse snapshot; null when it holds anything else. */
export function readClaudeAccountCopyFacts(value: unknown): ClaudeAccountCopyFacts | null {
  const stored = asRecord(value)
  if (!stored) {
    return null
  }
  const facts: ClaudeAccountCopyFacts = {}
  for (const key of ['claudeForkedFromSessionId', 'claudeOwnerAccountUuid'] as const) {
    if (stored[key] === undefined) {
      continue
    }
    const id = boundedClaudeAccountCopyId(stored[key])
    if (!id) {
      return null
    }
    facts[key] = id
  }
  return facts
}
