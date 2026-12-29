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
  watchWorkerDispatchUsageCutoff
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
    readUsage: (dispatch) => readRunningDispatchUsage(clients, dispatch),
    halt: (dispatchId, reason) => {
      void stopWorkerAndHelpers(runtime, dispatchId, undefined)
        .then(() =>
          runtime.parts.orchestration.openedDb?.workerStops.recordWorkerStopReason(
            dispatchId,
            usageCutoffStopReason(reason)
          )
        )
        .catch((error: unknown) => {
          console.warn('[orchestration] per-dispatch usage cutoff stop failed', dispatchId, error)
        })
    }
  })
  onHostShutdown(stop)
}

async function readRunningDispatchUsage(
  clients: UsageClients,
  dispatch: RunningWorkerDispatchForCutoff
): Promise<AutomationRunUsage | null> {
  // A chat worker's record names its provider session, which the usage index keys exactly.
  const record = dispatch.orcaSessionId
    ? readAgentSessionRecordStore()?.getRecord(dispatch.orcaSessionId)
    : null
  const agent = record?.provider ?? dispatch.agent
  const client = agent === 'claude' ? clients.claude : agent === 'codex' ? clients.codex : null
  if (!client) {
    return null
  }
  return client.getAutomationRunUsage({
    worktreeId: dispatch.worktreeId,
    terminalSessionId: null,
    providerSessionId: record
      ? (agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId ?? null)
      : null,
    startedAt: dispatch.startedAt,
    completedAt: Date.now()
  })
}
