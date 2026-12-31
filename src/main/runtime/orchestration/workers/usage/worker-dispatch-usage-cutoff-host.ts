import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { AutomationUsageClient } from '#shared/backend/backend-service-contract'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { readAgentSessionRecordStore } from '../../addressing/session-lineage/structured-session-lineage'
import { onHostShutdown } from '../../../../host/host-shutdown-state'
import { stopWorkerAndHelpers } from '../../../rpc/methods/orchestration/worker/worker-stop'
import { orchestrationReader } from '../../db/reader-worker/orchestration-reader-client'
import {
  usageCutoffStopReason,
  watchWorkerDispatchUsageCutoff,
  type DispatchUsageBreach
} from './worker-dispatch-usage-cutoff'
import type { RunningWorkerDispatchForCutoff } from '../../db/worker-dispatch/running-worker-dispatches-read'

type UsageClients = { claude: AutomationUsageClient | null; codex: AutomationUsageClient | null }

/** Starts the per-Dispatch usage kill-switch; arms nothing unless a threshold is set. */
export function hostWorkerDispatchUsageCutoff(
  runtime: OrcaRuntimeService,
  clients: UsageClients
): void {
  const stop = watchWorkerDispatchUsageCutoff({
    listRunning: () => {
      // Not open means no worker was started or recovered in this process.
      const db = runtime.parts.orchestration.openedDb
      return db ? orchestrationReader().read(db, 'runningWorkerDispatchesForUsageCutoff', {}) : null
    },
    readUsage: (dispatch) => readRunningDispatchUsage(runtime, clients, dispatch),
    halt: (dispatchId, reason) => {
      void stopWorkerOverUsage(runtime, dispatchId, reason).catch((error: unknown) => {
        console.warn('[orchestration] per-dispatch usage cutoff stop failed', dispatchId, error)
      })
    }
  })
  onHostShutdown(stop)
}

export async function stopWorkerOverUsage(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  reason: DispatchUsageBreach
): Promise<void> {
  const db = runtime.parts.orchestration.openedDb
  // It may have settled, or begun another stop, while its usage was read.
  if (db?.workerDispatches.getWorkerDispatch(dispatchId)?.state !== 'ready') {
    return
  }
  const receipt = await stopWorkerAndHelpers(runtime, dispatchId, undefined)
  // An unproven stop keeps its own diagnostic in last_error.
  if (receipt.state === 'stopped' && !receipt.alreadySettled) {
    db.workerStops.recordWorkerStopReason(dispatchId, usageCutoffStopReason(reason))
  }
}

/** Null without the worker's own provider session: worktree usage may be another session's. */
export async function readRunningDispatchUsage(
  runtime: OrcaRuntimeService,
  clients: UsageClients,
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
    worktreeId: dispatch.worktreeId,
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
  const record = dispatch.orcaSessionId
    ? readAgentSessionRecordStore()?.getRecord(dispatch.orcaSessionId)
    : null
  if (record) {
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
