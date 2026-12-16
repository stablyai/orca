import type { OrchestrationDbConnection } from '../../db/orchestration-db'
import { orchestrationReader } from '../../db/reader-worker/orchestration-reader-client'
import {
  agentUsageProvider,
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
  if (!dispatch.agent) {
    return Promise.resolve(
      unavailableAgentUsage(
        Date.now(),
        null,
        'remote_usage_unavailable',
        'This Dispatch has no local worker.'
      )
    )
  }
  return collectAgentWindowUsage(
    dispatch.agent,
    {
      worktreeId: dispatch.worktreeId,
      terminalSessionId: null,
      providerSessionId: chatProviderSessionId(
        dispatch.orcaSessionId,
        agentUsageProvider(dispatch.agent)
      ),
      startedAt: dispatch.startedAt,
      completedAt: dispatch.completedAt
    },
    clients
  )
}

let pass: Promise<void> | null = null

/** Records usage on settled worker Dispatches that have none; one pass at a time per process. */
export function recordSettledWorkerUsage(
  connection: OrchestrationDbConnection,
  clients: AgentUsageClients | null,
  now = Date.now()
): Promise<void> {
  // Before the usage stores start, a pass would record every Dispatch as unavailable for good.
  if (!clients) {
    return Promise.resolve()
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
          agent: dispatch.agent,
          resumed: dispatch.resumed,
          usage
        })
      }
    } finally {
      pass = null
    }
  })()
  return pass
}
