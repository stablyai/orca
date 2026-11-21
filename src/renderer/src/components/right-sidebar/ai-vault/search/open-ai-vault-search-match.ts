import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { openNativeChatFindAtMessage } from '@/components/native-chat/viewport/find/native-chat-open-find'
import type { NativeChatOpenFind } from '@/components/native-chat/viewport/find/native-chat-open-find'
import { splitAiVaultSearchQuery } from '../../../../../../shared/ai-vault/search/ai-vault-search-query-operators'
import type { AiVaultSearchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-types'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export function aiVaultSearchFindRequest(
  hit: AiVaultSearchHit,
  query: string
): NativeChatOpenFind | null {
  const evidence = hit.evidence
  if (!evidence || evidence.messageAnchor === undefined) {
    return null
  }
  const plain = evidence.snippet.replace(/\[\[|\]\]/g, '')
  const phrase = splitAiVaultSearchQuery(query).terms.join(' ')
  const at = phrase ? plain.toLocaleLowerCase().indexOf(phrase.toLocaleLowerCase()) : -1
  const longest = Array.from(evidence.snippet.matchAll(/\[\[([^\]]+)\]\]/g)).reduce(
    (word, match) => (match[1]!.length > word.length ? match[1]! : word),
    ''
  )
  const text = at >= 0 ? plain.slice(at, at + phrase.length) : longest || phrase
  return text
    ? { query: text, messageAnchor: evidence.messageAnchor, sourceSessionId: hit.sessionId }
    : null
}

export async function openAiVaultSearchMatch(
  hit: AiVaultSearchHit,
  request: NativeChatOpenFind
): Promise<void> {
  if (!hit.structuredSession) {
    return
  }
  const owner = parseExecutionHostId(hit.executionHostId)
  const target =
    owner?.kind === 'runtime'
      ? { kind: 'environment' as const, environmentId: owner.environmentId }
      : undefined
  const opened = await openDesktopStructuredSession(
    { kind: 'history', structuredSession: hit.structuredSession, agent: hit.agent },
    { target, retry: () => openAiVaultSearchMatch(hit, request) }
  )
  if (opened.kind === 'opened') {
    openNativeChatFindAtMessage(
      { tabId: opened.tab.id, worktreeId: opened.target.worktreeId },
      request
    )
  }
}
