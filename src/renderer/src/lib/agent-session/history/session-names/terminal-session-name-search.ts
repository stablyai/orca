import {
  aiVaultHistoryAgents,
  type AiVaultAgent
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  AI_VAULT_SEARCH_NAMED_SESSIONS_MAX,
  aiVaultTitleFit,
  aiVaultTitleMatchesTerms,
  aiVaultTitleQuery,
  type AiVaultSearchNamedSession
} from '../../../../../../shared/ai-vault/search/ai-vault-search-title-match'
import { terminalSessionNameEntries } from './terminal-session-names'

/** History rows whose saved tab name has the query's words; a null host takes every host's. */
export function terminalSessionsNamed(
  query: string,
  executionHostId: string | null,
  agents: readonly AiVaultAgent[]
): AiVaultSearchNamedSession[] {
  const titleQuery = aiVaultTitleQuery(query)
  const named: AiVaultSearchNamedSession[] = []
  if (titleQuery.terms.length === 0) {
    return named
  }
  for (const [key, entry] of terminalSessionNameEntries()) {
    const separator = key.indexOf('\0')
    if (
      (executionHostId === null || key.slice(0, separator) === executionHostId) &&
      aiVaultTitleMatchesTerms(entry.title, titleQuery.terms)
    ) {
      const sessionId = key.slice(separator + 1)
      // The request schema refuses longer ids, and with them the whole search.
      if (sessionId.length <= 512) {
        const fit = aiVaultTitleFit(entry.title, titleQuery)
        for (const agent of aiVaultHistoryAgents(entry.agent)) {
          if (agents.includes(agent)) {
            named.push({ agent, sessionId, fit })
          }
        }
      }
    }
  }
  // The host adds its chat names to the same list; each side keeps to half.
  return named.slice(0, AI_VAULT_SEARCH_NAMED_SESSIONS_MAX / 2)
}
