import { BotSessionAccounts } from '../../../bots/accounts/bot-session-accounts'
import { loadedBotGroupMemberBotId } from '../../../bots/groups/bot-group-runtime-registry'
import type { SavedAccountHost } from '../../../saved-accounts/saved-account-providers'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { structuredWorkerIdentities } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { structuredWorkerProcessIncarnation } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import type { StructuredChatHostDeps } from './structured-chat-host-contract'

/** Bots' own accounts over this host's bots, chats and Dispatches. */
export function structuredBotSessionAccounts(
  { host, bots, orchestration }: Pick<StructuredChatHostDeps, 'host' | 'bots' | 'orchestration'>,
  accounts: SavedAccountHost
): BotSessionAccounts {
  const dispatchById = (id: string) =>
    orchestration.getExistingOrchestrationDb()?.dispatches.getDispatchContextById(id)
  return new BotSessionAccounts({
    accounts,
    bots: () => bots.records.list(),
    groupSeatBotId: (sessionId) => loadedBotGroupMemberBotId(host.key, sessionId),
    chatRoot: (sessionId) => createChatOrcaSessionIdResolver()(sessionId),
    workspaceOfSession: (sessionId) =>
      readAgentSessionRecordStore()?.getRecord(sessionId)?.location.workspaceId,
    dispatchOfWorker: (root) => {
      // A worker starts before its Dispatch names its chat, so its identity says which one it is for.
      const starting = structuredWorkerIdentities.getBySessionId(root)?.dispatchId
      return starting
        ? dispatchById(starting)
        : orchestration
            .getExistingOrchestrationDb()
            ?.dispatchLookup.creatingDispatchOfWorkerSession(
              root,
              structuredWorkerProcessIncarnation(root)
            )
    },
    dispatchById
  })
}
