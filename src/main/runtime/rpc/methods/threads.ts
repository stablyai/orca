import { ThreadDelegationsRead } from '../../../../shared/rpc-contract/threads/thread-delegations-params'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../agent-session/installation/structured-agent-session-host-refusal'
import { readChatParents } from '../../orchestration/chat-delegations/chat-delegations'
import { defineMethod, notShared } from '../core'

export const THREAD_METHODS = [
  defineMethod({
    name: 'threads.delegations',
    ...notShared('workspace'),
    params: ThreadDelegationsRead,
    handler: async ({ ids }, { runtime }) => {
      // Its records tell which chats /clear continued.
      await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
        runtime.ensureStructuredAgentSessionHost()
      ).catch(() => undefined)
      return { parents: readChatParents(runtime.getOrchestrationDb(), ids) }
    }
  })
] as const
