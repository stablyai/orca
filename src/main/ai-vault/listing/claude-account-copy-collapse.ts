import type { AiVaultListResult, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  boundedClaudeAccountCopyId,
  type AiVaultScannedSession
} from '../scanners/claude/claude-account-copy-facts'

export function withoutClaudeAccountCopyFacts(session: AiVaultScannedSession): AiVaultSession {
  if (
    session.claudeForkedFromSessionId === undefined &&
    session.claudeOwnerAccountUuid === undefined
  ) {
    return session
  }
  const { claudeForkedFromSessionId: _source, claudeOwnerAccountUuid: _owner, ...rest } = session
  return rest
}

/** Lists each account-copy chain once, as its newest member; also strips the main-only facts. */
export function collapseClaudeAccountCopies(
  sessions: readonly AiVaultScannedSession[]
): AiVaultSession[] {
  const keyOf = (session: AiVaultSession, sessionId: string): string =>
    `${session.executionHostId}\0${sessionId}`
  const indexByKey = new Map<string, number>()
  sessions.forEach((session, index) => {
    const key = keyOf(session, session.sessionId)
    if (session.agent === 'claude' && !indexByKey.has(key)) {
      indexByKey.set(key, index)
    }
  })

  const parents = sessions.map((_, index) => index)
  const rootOf = (index: number): number => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]]
      index = parents[index]
    }
    return index
  }
  sessions.forEach((session, index) => {
    const sourceId = boundedClaudeAccountCopyId(session.claudeForkedFromSessionId)
    const owner = boundedClaudeAccountCopyId(session.claudeOwnerAccountUuid)
    if (session.agent !== 'claude' || !sourceId || !owner) {
      return
    }
    const source = indexByKey.get(keyOf(session, sourceId))
    if (source === undefined) {
      return
    }
    // The same owner means the user's own branch, which stays its own entry.
    const sourceOwner = boundedClaudeAccountCopyId(sessions[source].claudeOwnerAccountUuid)
    if (sourceOwner && sourceOwner !== owner) {
      parents[rootOf(index)] = rootOf(source)
    }
  })

  const chains = new Map<number, { newest: number; size: number }>()
  sessions.forEach((session, index) => {
    const root = rootOf(index)
    const chain = chains.get(root)
    if (!chain) {
      chains.set(root, { newest: index, size: 1 })
      return
    }
    chain.size++
    if (isNewer(session, sessions[chain.newest])) {
      chain.newest = index
    }
  })

  return sessions.flatMap((session, index) => {
    const chain = chains.get(rootOf(index))
    if (!chain || chain.newest !== index) {
      return []
    }
    const listed = withoutClaudeAccountCopyFacts(session)
    return [chain.size > 1 ? { ...listed, accountCopyCount: chain.size - 1 } : listed]
  })
}

function isNewer(candidate: AiVaultSession, current: AiVaultSession): boolean {
  const time = (value: string | null): number => (value ? Date.parse(value) || 0 : 0)
  const modified = time(candidate.modifiedAt) - time(current.modifiedAt)
  return modified > 0 || (modified === 0 && time(candidate.updatedAt) > time(current.updatedAt))
}

/** Collapsed rows count as hidden so depth checks ("Show more") still see them. */
export function collapseAccountCopiesInListResult(result: AiVaultListResult): AiVaultListResult {
  const sessions = collapseClaudeAccountCopies(result.sessions)
  const hidden = result.sessions.length - sessions.length
  return {
    ...result,
    sessions,
    ...(hidden > 0 ? { hiddenRowCount: (result.hiddenRowCount ?? 0) + hidden } : {})
  }
}
