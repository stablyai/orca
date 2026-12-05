import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExactWorkerProviderSession } from '../../../../../../../shared/orchestration/workers/orchestration-worker-output'
import { normalizeAgentProviderSession } from '../../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  findHeldWorkerResourceForPane,
  recordWorkerResumeSession
} from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { orchestrationTimestampToMs } from '../output/worker-output'

/** Save the terminal agent's conversation while its hook rows still name it: at its report, and before stop or release closes it. */
const DOUBAO_SESSION_RECEIPT_WAIT_MS = 2_000
const DOUBAO_SESSION_RECEIPT_POLL_MS = 25

/** The stderr event may arrive just after readiness; briefly wait so a live worker is resumable immediately. */
export async function captureWorkerResumeSessionWhenAvailable(
  runtime: Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>,
  db: OrchestrationDb,
  resource: Pick<WorkerTerminalResourceRow, 'id' | 'terminal_handle' | 'pane_key' | 'process_incarnation'>,
  attachedAtMs: number
): Promise<void> {
  const deadline = Date.now() + DOUBAO_SESSION_RECEIPT_WAIT_MS
  do {
    captureWorkerResumeSession(runtime, db, resource, attachedAtMs)
    if (db.getWorkerTerminalResource(resource.id)?.resume_session) return
    if (Date.now() >= deadline) return
    await new Promise((resolve) => setTimeout(resolve, DOUBAO_SESSION_RECEIPT_POLL_MS))
  } while (true)
}

export function captureWorkerResumeSession(
  runtime: Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>,
  db: OrchestrationDb,
  resource: Pick<WorkerTerminalResourceRow, 'id' | 'terminal_handle' | 'pane_key' | 'process_incarnation'>,
  attachedAtMs: number
): void {
  if (isStructuredWorkerHandle(resource.terminal_handle)) {
    return
  }
  const reportedSession = runtime.getExactWorkerProviderSession(resource.terminal_handle, attachedAtMs)
  recordWorkerResumeSession(
    db,
    resource.id,
    reportedSession ?? doubaoAdapterSessionReceipt(resource, attachedAtMs, db.getWorkerTerminalResource(resource.id)?.origin_dispatch_id)
  )
}

/** The pane is gone, but its launch-bound adapter receipt may have outlived it. */
export function captureExitedDoubaoResumeSession(
  db: OrchestrationDb,
  resource: WorkerTerminalResourceRow
): void {
  if (isStructuredWorkerHandle(resource.terminal_handle)) return
  const origin = db.getWorkerDispatch(resource.origin_dispatch_id)
  if (!origin) return
  recordWorkerResumeSession(
    db,
    resource.id,
    doubaoAdapterSessionReceipt(
      resource,
      orchestrationTimestampToMs(origin.created_at),
      resource.origin_dispatch_id
    )
  )
}

/** The adapter captures Doubao's actual stderr event before worker completion; never infer a session id. */
function doubaoAdapterSessionReceipt(
  resource: Pick<WorkerTerminalResourceRow, 'terminal_handle' | 'pane_key' | 'process_incarnation'>,
  attachedAtMs: number,
  dispatchId: string | undefined
): ExactWorkerProviderSession | null {
  if (!resource.pane_key || !resource.process_incarnation || !dispatchId || !Number.isFinite(attachedAtMs)) return null
  try {
    const receiptPath = join(
      tmpdir(),
      'orca-doubao-adapter-session',
      `${Buffer.from(resource.terminal_handle).toString('base64url')}.json`
    )
    // A handle-keyed file is discovery only: never accept a provider session from it.
    // Validate before path construction, then cross-check the immutable nonce-keyed receipt.
    const index = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>
    if (typeof index.nonce !== 'string' || !/^[0-9a-f]{16}$/.test(index.nonce)) return null
    const receipt = JSON.parse(readFileSync(
      join(tmpdir(), 'orca-doubao-adapter-session', `${index.nonce}.json`), 'utf8'
    )) as Record<string, unknown>
    if (
      receipt.nonce !== index.nonce ||
      receipt.terminalHandle !== resource.terminal_handle ||
      receipt.paneKey !== resource.pane_key ||
      receipt.dispatchId !== dispatchId ||
      typeof receipt.sessionId !== 'string' ||
      receipt.sessionId.length === 0 ||
      Buffer.byteLength(receipt.sessionId, 'utf8') > 16 * 1024 ||
      typeof receipt.startedAt !== 'number' ||
      !Number.isFinite(receipt.startedAt) ||
      receipt.startedAt < attachedAtMs ||
      typeof receipt.capturedAt !== 'number' ||
      !Number.isFinite(receipt.capturedAt) ||
      receipt.capturedAt < receipt.startedAt ||
      receipt.capturedAt > Date.now() + 60_000
    ) {
      return null
    }
    const providerSession = normalizeAgentProviderSession({ key: 'session_id', id: receipt.sessionId })
    if (!providerSession) return null
    return {
      paneKey: resource.pane_key,
      processIncarnation: resource.process_incarnation,
      agent: 'doubao',
      providerSession,
      observedAt: receipt.capturedAt
    }
  } catch {
    return null
  }
}

/** The worker_done edge: its Dispatch's resource and attach time, read from the settled rows. */
export function captureReportedWorkerResumeSession(
  runtime: Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>,
  db: OrchestrationDb,
  dispatchId: string
): void {
  const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
  const worker = db.getWorkerDispatch(dispatchId)
  if (resource && worker) {
    captureWorkerResumeSession(runtime, db, resource, orchestrationTimestampToMs(worker.created_at))
  }
}

/** A `/clear` or resumed session in a worker's pane: keep its newest conversation as it moves. */
export function watchMovedWorkerResumeSessions(
  runtime: Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>,
  getDb: () => OrchestrationDb | null
): (sessions: readonly { paneKey: string; sessionId: string }[]) => void {
  return (sessions) => {
    const db = getDb()
    for (const { paneKey } of db ? sessions : []) {
      const owner = db && findHeldWorkerResourceForPane(db, paneKey)?.owner_dispatch_id
      if (db && owner) {
        captureReportedWorkerResumeSession(runtime, db, owner)
      }
    }
  }
}
