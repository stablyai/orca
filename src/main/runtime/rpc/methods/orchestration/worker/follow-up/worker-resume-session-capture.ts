import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import { lstatSync, readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExactWorkerProviderSession } from '../../../../../../../shared/orchestration/workers/orchestration-worker-output'
import { normalizeAgentProviderSession } from '../../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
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
/** Receipts are small JSON documents; refuse to read anything larger before parsing. */
const DOUBAO_RECEIPT_FILE_MAX_BYTES = 64 * 1024

/** The stderr event may arrive just after readiness; briefly wait so a live worker is resumable immediately. */
export async function captureWorkerResumeSessionWhenAvailable(
  runtime: Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>,
  db: OrchestrationDb,
  resource: Pick<WorkerTerminalResourceRow, 'id' | 'terminal_handle' | 'pane_key' | 'process_incarnation'>,
  attachedAtMs: number
): Promise<void> {
  const deadline = performance.now() + DOUBAO_SESSION_RECEIPT_WAIT_MS
  do {
    if (captureWorkerResumeSession(runtime, db, resource, attachedAtMs)) return
    if (performance.now() >= deadline) return
    await new Promise((resolve) => setTimeout(resolve, DOUBAO_SESSION_RECEIPT_POLL_MS))
  } while (true)
}

/** Records the conversation this pane reports, if any; returns whether this round captured one. */
export function captureWorkerResumeSession(
  runtime: Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>,
  db: OrchestrationDb,
  resource: Pick<WorkerTerminalResourceRow, 'id' | 'terminal_handle' | 'pane_key' | 'process_incarnation'>,
  attachedAtMs: number
): boolean {
  if (isStructuredWorkerHandle(resource.terminal_handle)) {
    return false
  }
  const reportedSession = runtime.getExactWorkerProviderSession(resource.terminal_handle, attachedAtMs)
  const session = reportedSession ?? doubaoAdapterSessionReceipt(resource, attachedAtMs, db.getWorkerTerminalResource(resource.id)?.origin_dispatch_id)
  if (!session || !isTuiAgent(session.agent)) return false
  // An already-recorded session must not block a newer one: /clear or a resumed conversation overwrites it.
  const before = db.getWorkerTerminalResource(resource.id)?.resume_session
  recordWorkerResumeSession(db, resource.id, session)
  const after = db.getWorkerTerminalResource(resource.id)?.resume_session
  return Boolean(after) && after !== before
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
    const receiptDir = join(tmpdir(), 'orca-doubao-adapter-session')
    // A planted symlink or non-directory must not become the source of a provider session.
    const receiptDirStat = lstatSync(receiptDir)
    if (!receiptDirStat.isDirectory() || receiptDirStat.isSymbolicLink()) return null
    // A handle-keyed file is discovery only: never accept a provider session from it.
    // Validate before path construction, then cross-check the immutable nonce-keyed receipt.
    const indexPath = join(receiptDir, `${Buffer.from(resource.terminal_handle).toString('base64url')}.json`)
    const indexStat = lstatSync(indexPath)
    if (!indexStat.isFile() || indexStat.size > DOUBAO_RECEIPT_FILE_MAX_BYTES) return null
    const index = JSON.parse(readFileSync(indexPath, 'utf8')) as Record<string, unknown>
    if (typeof index.nonce !== 'string' || !/^[0-9a-f]{16}$/.test(index.nonce)) return null
    const noncePath = join(receiptDir, `${index.nonce}.json`)
    const nonceStat = lstatSync(noncePath)
    if (!nonceStat.isFile() || nonceStat.size > DOUBAO_RECEIPT_FILE_MAX_BYTES) return null
    const receipt = JSON.parse(readFileSync(noncePath, 'utf8')) as Record<string, unknown>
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
