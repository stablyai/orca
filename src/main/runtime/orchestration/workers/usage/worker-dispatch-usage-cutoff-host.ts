import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { AutomationUsageClient } from '#shared/backend/backend-service-contract'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../addressing/session-lineage/structured-session-lineage'
import { stopWorkerAndHelpers } from '../../../rpc/methods/orchestration/worker/worker-stop'
import { orchestrationReader } from '../../db/reader-worker/orchestration-reader-client'
import {
  usageCutoffStopReason,
  watchWorkerDispatchUsageCutoff,
  type DispatchUsageBreach
} from './worker-dispatch-usage-cutoff'
import type { RunningWorkerDispatchForCutoff } from '../../db/worker-dispatch/running-worker-dispatches-read'

export type DispatchUsageClients = {
  claude: AutomationUsageClient | null
  codex: AutomationUsageClient | null
}

/** Use armWorkerDispatchUsageCutoff, which keeps one watcher per process. */
export function hostWorkerDispatchUsageCutoff(
  runtime: OrcaRuntimeService,
  clients: DispatchUsageClients
): () => void {
  return watchWorkerDispatchUsageCutoff({
    listRunning: () => {
      // Not open means no worker was started or recovered in this process.
      const db = runtime.parts.orchestration.openedDb
      return db ? orchestrationReader().read(db, 'runningWorkerDispatchesForUsageCutoff', {}) : null
    },
    readUsage: (dispatch) => readRunningDispatchUsage(runtime, clients, dispatch),
    halt: (dispatch, reason, usage) => {
      void stopWorkerOverUsage(runtime, dispatch, reason, usage.providerSessionId).catch(
        (error: unknown) => {
          console.warn('[orchestration] per-dispatch usage cutoff stop failed', dispatch.id, error)
        }
      )
    }
  })
}

export async function stopWorkerOverUsage(
  runtime: OrcaRuntimeService,
  dispatch: RunningWorkerDispatchForCutoff,
  reason: DispatchUsageBreach,
  measuredSessionId: string | null
): Promise<void> {
  const db = runtime.parts.orchestration.openedDb
  // While its usage was read it may have settled, begun another stop, or moved on with /clear.
  if (
    db?.workerDispatches.getWorkerDispatch(dispatch.id)?.state !== 'ready' ||
    workerProviderSession(runtime, dispatch)?.id !== measuredSessionId
  ) {
    return
  }
  const receipt = await stopWorkerAndHelpers(runtime, dispatch.id, undefined)
  // An unproven stop keeps its own diagnostic in last_error.
  if (receipt.state === 'stopped' && !receipt.alreadySettled) {
    db.workerStops.recordWorkerStopReason(dispatch.id, usageCutoffStopReason(reason))
  }
}

/** Null without the worker's own provider session: worktree usage may be another session's. */
export async function readRunningDispatchUsage(
  runtime: OrcaRuntimeService,
  clients: DispatchUsageClients,
  dispatch: RunningWorkerDispatchForCutoff
): Promise<AutomationRunUsage | null> {
  const session = workerProviderSession(runtime, dispatch)
  const client =
    session?.agent === 'claude' ? clients.claude : session?.agent === 'codex' ? clients.codex : null
  if (!session || !client) {
    return null
  }
  // A session that predates the Dispatch (a reused chat or terminal) reads as unavailable.
  return client.getAutomationRunUsage({
    // The session is exact; a worktree would drop what it spent in other folders.
    worktreeId: null,
    terminalSessionId: null,
    providerSessionId: session.id,
    startedAt: dispatch.startedAt,
    completedAt: Date.now()
  })
}

function workerProviderSession(
  runtime: OrcaRuntimeService,
  dispatch: RunningWorkerDispatchForCutoff
): { agent: string; id: string } | null {
  // A Dispatch keeps naming the chat it started in after /clear.
  const chat = dispatch.orcaSessionId
    ? resolveLineageRunningSession(readAgentSessionRecordStore(), dispatch.orcaSessionId)
    : null
  if (chat && chat.kind !== 'unverifiable') {
    const { record } = chat
    const id = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId
    return id ? { agent: record.provider, id } : null
  }
  const reported = dispatch.terminalHandle
    ? runtime.parts.workers.getExactWorkerProviderSession(
        dispatch.terminalHandle,
        dispatch.startedAt
      )
    : null
  // Another agent run inside the worker's pane reports its own session there.
  return reported && reported.agent === dispatch.agent
    ? { agent: reported.agent, id: reported.providerSession.id }
    : null
}
