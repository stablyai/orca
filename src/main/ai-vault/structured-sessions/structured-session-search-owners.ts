import type { AiVaultSearchResponse } from '../../../shared/ai-vault/search/ai-vault-search-types'
import type { AiVaultSearchNamedSession } from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import type { SessionSearchTransport } from '../../../shared/ai-vault/search/ai-vault-search-transport'
import { ensureStructuredAgentSessionHostUnlessRefused } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { historyRowsOfMovedChats } from './structured-chat-moved-search'
import { historyRowsOfChatsNamed } from './structured-chat-name-search'
import {
  finalizeUnprojectedSearchResponse,
  projectStructuredAiVaultSearchResponse,
  type StructuredChatOpener
} from './structured-session-ownership'

/** Keep search available when the chat host cannot install; return hits without ownership metadata. */
export async function searchWithStructuredOwners(
  /** Given this host's chats whose name matches the query: the index cannot see chat names. */
  search: (
    chatNamed: AiVaultSearchNamedSession[],
    /** This host's moved chats, for a scoped search: their transcripts name the old folder. */
    movedChats?: typeof historyRowsOfMovedChats
  ) => Promise<AiVaultSearchResponse>,
  options: {
    /** The query whose words chat names are matched against; absent when the caller matches names itself. */
    query?: string
    ensureHost?: (() => Promise<unknown>) | undefined
    opensChat: StructuredChatOpener
    transport?: SessionSearchTransport
  }
): Promise<AiVaultSearchResponse> {
  const { ensureHost } = options
  // Chat names are read from the host, so the search starts once it is known to be there.
  const hostReady = ensureHost
    ? await ensureStructuredAgentSessionHostUnlessRefused(ensureHost).then(
        () => true,
        (error: unknown) => {
          console.warn('[ai-vault-search] returning hits without native chat owners', error)
          return false
        }
      )
    : true
  const response = await search(
    hostReady && options.query ? historyRowsOfChatsNamed(options.query) : [],
    hostReady ? historyRowsOfMovedChats : undefined
  )
  return hostReady
    ? projectStructuredAiVaultSearchResponse(response, options.opensChat, options.transport)
    : finalizeUnprojectedSearchResponse(response, options.transport)
}
