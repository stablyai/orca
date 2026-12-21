import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  listOwnershipWithDisplaced,
  listStructuredProviderSessionOwnership,
  withDisplacedEntries,
  type StructuredProviderSessionOwnership
} from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { ownershipMatchesResumePath } from './history-row-ownership-lookup'

/** Live links plus displaced rows matched on identity before decoding; an ID-only check reads the exact index. */
export function resumeOwnershipCandidates(
  owners: ReadonlySet<string>,
  sessionId: string | undefined,
  filePath: string
): StructuredProviderSessionOwnership[] {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store) {
    return []
  }
  const views = store.listConversations()
  if (!filePath) {
    const entries = sessionId
      ? [...owners].flatMap((owner) => store.findOwnedConversations?.(owner, sessionId) ?? [])
      : []
    return withDisplacedEntries(store, listStructuredProviderSessionOwnership(views), entries)
  }
  return listOwnershipWithDisplaced(
    store,
    views,
    (entry, view) =>
      owners.has(entry.provider) &&
      (entry.providerSessionId === sessionId ||
        ownershipMatchesResumePath(
          { providerSessionId: entry.providerSessionId, wslDistro: view.location.wslDistro },
          filePath
        ))
  )
}
