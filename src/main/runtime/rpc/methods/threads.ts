import { ThreadDelegationsRead } from '../../../../shared/rpc-contract/threads/thread-delegations-params'
import { ThreadSearch } from '../../../../shared/rpc-contract/threads/thread-search-params'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../agent-session/installation/structured-agent-session-host-refusal'
import { readChatParents } from '../../orchestration/chat-delegations/chat-delegations'
import { defineMethod, notShared } from '../core'
import type { OrcaRuntimeService } from '../../orca-runtime'

const ensureHost = (runtime: OrcaRuntimeService) =>
  ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
    runtime.ensureStructuredAgentSessionHost()
  ).catch(() => undefined)

export const THREAD_METHODS = [
  defineMethod({
    name: 'threads.delegations',
    ...notShared('workspace'),
    params: ThreadDelegationsRead,
    handler: async ({ ids }, { runtime }) => {
      // Its records tell which chats /clear continued.
      await ensureHost(runtime)
      return { parents: readChatParents(runtime.getOrchestrationDb(), ids) }
    }
  }),
  /** Which of these chats hold the words in what was said. */
  defineMethod({
    name: 'threads.search',
    ...notShared('workspace'),
    params: ThreadSearch,
    handler: async ({ query, chats }, { runtime, signal }) => {
      await ensureHost(runtime)
      const { searchThreads } = await import('../../threads/thread-search')
      return searchThreads(
        chats,
        query,
        async (sessionId) => {
          const host = getStructuredAgentSessionHost()
          if (!host) {
            throw new Error('No saved chats on this host')
          }
          const reads = journalSqlReads(host.deps.journalDatabase.readers, sessionId)
          // Opening keeps a chat in memory, so only one an older build saved is opened, to convert it.
          return reads.findRows().then(
            () => reads,
            () => host.journalReads(sessionId)
          )
        },
        signal
      )
    }
  })
] as const
