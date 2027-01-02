import { agentHookServer } from '../agent-hooks/server/agent-hook-server'

const MAX_CONVERSATION_SNIPPETS = 6
const MAX_CONVERSATION_SNIPPET_CHARS = 4096

/** Reads bounded in-memory agent status snippets for identifier extraction only; raw prose is never returned. */
export function collectAgentConversationTexts(worktreeId: string): string[] {
  try {
    const rows = agentHookServer.getStatusSnapshot({ excludeEndedProviderSessions: true })
    const snippets: string[] = []
    for (const row of rows) {
      if (row.worktreeId !== worktreeId) {
        continue
      }
      if (row.lastAssistantMessage) {
        snippets.push(row.lastAssistantMessage.slice(0, MAX_CONVERSATION_SNIPPET_CHARS))
      }
      if (snippets.length >= MAX_CONVERSATION_SNIPPETS) {
        break
      }
    }
    return snippets
  } catch {
    return []
  }
}
