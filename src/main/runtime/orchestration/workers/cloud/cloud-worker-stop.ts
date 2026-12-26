import type { WorkerStopReceipt } from '../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import { cloudChatProvider } from '../../../../../shared/agent-launch/cloud/cloud-chat-agent'
import { readCloudChatThread } from '../../../../cloud-chat/launch/cloud-chat-thread-lookup'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { cloudWorkerOf } from './cloud-worker'

/** What a stop leaves running, for a vendor whose CLI has no way to stop a cloud session. */
export async function cloudWorkerLeftRunning(
  db: OrchestrationDb,
  dispatchId: string,
  sessionId: string
): Promise<NonNullable<WorkerStopReceipt['stillRunning']> | null> {
  const worker = cloudWorkerOf(db, dispatchId)
  const provider = worker && cloudChatProvider(worker.agent)
  if (!provider || provider.stopsTurns) {
    return null
  }
  const host = getStructuredAgentSessionHost()
  const url = host ? (await readCloudChatThread(host, sessionId)).url : null
  return { where: provider.label, url }
}

export function cloudWorkerStopNote({
  where,
  url
}: NonNullable<WorkerStopReceipt['stillRunning']>): string {
  return `Orca stopped following this worker, but ${where} can only be stopped on its own page, so it may still be running${url ? `: ${url}` : '.'}`
}
