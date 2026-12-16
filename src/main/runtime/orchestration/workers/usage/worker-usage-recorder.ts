import type { OrchestrationDbConnection } from '../../db/orchestration-db'
import { orchestrationReader } from '../../db/reader-worker/orchestration-reader-client'
import {
  agentUsageProvider,
  chatProvider,
  chatProviderSessionId,
  collectAgentWindowUsage,
  unavailableAgentUsage,
  type AgentUsageClients
} from '../../../../usage/agent-window/agent-window-usage'
import type { WorkerDispatchAwaitingUsage } from './worker-dispatch-usage'
import { writeWorkerDispatchUsage } from './worker-dispatch-usage-write'

/** Bounds one pass, so a first read after many settled workers stays quick; the rest wait for the next. */
const DISPATCHES_PER_PASS = 20

function collect(
  dispatch: WorkerDispatchAwaitingUsage,
  clients: AgentUsageClients
): ReturnType<typeof collectAgentWindowUsage> {
  // A chat worker's own record names its agent even when the start did not.
  const agent = dispatch.agent ?? chatProvider(dispatch.orcaSessionId)
  const provider = agentUsageProvider(agent)
  if (!agent) {
    return Promise.resolve(
      unavailableAgentUsage(
        Date.now(),
        null,
        'remote_usage_unavailable',
        'This Dispatch has no local worker.'
      )
    )
  }
  // Claude's and Codex's usage stores total a whole provider session, so a session shared with
  // another Dispatch would count that Dispatch's turns too.
  if (
    (provider === 'claude' || provider === 'codex') &&
    (dispatch.resumed || dispatch.continuedSoon)
  ) {
    return Promise.resolve(
      unavailableAgentUsage(
        Date.now(),
        provider,
        'ambiguous_session',
        "Another Dispatch shared this worker's session, and its usage is only known per session."
      )
    )
  }
  return collectAgentWindowUsage(
    agent,
    {
      worktreeId: dispatch.worktreeId,
      terminalSessionId: null,
      providerSessionId: chatProviderSessionId(dispatch.orcaSessionId, provider),
      startedAt: dispatch.startedAt,
      completedAt: dispatch.completedAt
    },
    clients
  )
}

let pass: Promise<boolean> | null = null

/** Records usage on settled worker Dispatches that have none; one pass at a time per process.
 *  Resolves true when more may be waiting for a later pass. */
export function recordSettledWorkerUsage(
  connection: OrchestrationDbConnection,
  clients: AgentUsageClients | null,
  now = Date.now()
): Promise<boolean> {
  // Before the usage stores start, a pass would record every Dispatch as unavailable for good.
  if (!clients) {
    return Promise.resolve(false)
  }
  pass ??= (async () => {
    try {
      const awaiting = await orchestrationReader().read(
        connection,
        'workerDispatchesAwaitingUsage',
        { now, limit: DISPATCHES_PER_PASS }
      )
      for (const dispatch of awaiting) {
        const usage = await collect(dispatch, clients)
        writeWorkerDispatchUsage(connection, dispatch.id, {
          agent: dispatch.agent ?? chatProvider(dispatch.orcaSessionId),
          resumed: dispatch.resumed,
          usage
        })
      }
      return awaiting.length === DISPATCHES_PER_PASS
    } finally {
      pass = null
    }
  })()
  return pass
}
