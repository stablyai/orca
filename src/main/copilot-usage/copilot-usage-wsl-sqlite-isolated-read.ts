import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { WSL_TRANSCRIPT_FS_SCAN_TIMEOUT_MS } from '../native-chat/transcript-filesystem/wsl-transcript-fs-gate'
import { admitWslTranscriptPath } from '../native-chat/transcript-filesystem/wsl-transcript-running-admission'
import { reportUsageScanWorkerChild } from '../usage/scan-worker/usage-scan-worker-owned-child'
import type {
  CopilotWslSqliteProcessRequest,
  CopilotWslSqliteProcessResponse
} from './copilot-usage-wsl-sqlite-protocol'
import { forkCopilotWslSqliteProcess } from './copilot-usage-wsl-sqlite-process-spawn'
import { readCopilotSessionStoreParsedEventsFromDatabase } from './copilot-usage-wsl-sqlite-session-read'
import type { CopilotUsageParsedEvent } from './types'

// Tests that run inside another worker reuse the in-process reader like WSL transcript FS vitest mode.
function copilotWslSqliteReadInVitestWorker(): boolean {
  return process.env.VITEST === 'true' && '__vitest_worker__' in globalThis
}

async function readCopilotWslSessionStoreViaProcess(
  dbPath: string,
  timeoutMs: number
): Promise<CopilotUsageParsedEvent[]> {
  const request: CopilotWslSqliteProcessRequest = { id: 1, dbPath }
  const child = forkCopilotWslSqliteProcess()
  reportUsageScanWorkerChild(child.pid, true)
  return new Promise<CopilotUsageParsedEvent[]>((resolve, reject) => {
    let settled = false
    const finish = (error: Error | null, events?: CopilotUsageParsedEvent[]): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      child.removeAllListeners()
      child.on('error', () => {})
      if (!child.killed) {
        child.kill('SIGKILL')
      }
      reportUsageScanWorkerChild(child.pid, false)
      if (error) {
        reject(error)
        return
      }
      resolve(events ?? [])
    }
    const timer = setTimeout(
      () => finish(new Error(`Copilot WSL session-store read timed out after ${timeoutMs}ms`)),
      timeoutMs
    )
    timer.unref?.()
    child.once('message', (response: CopilotWslSqliteProcessResponse) => {
      if (response.id !== request.id) {
        return
      }
      if (response.ok) {
        finish(null, response.events)
        return
      }
      finish(new Error(response.error))
    })
    child.once('error', (error) =>
      finish(error instanceof Error ? error : new Error(String(error)))
    )
    child.once('exit', (code, signal) => {
      if (!settled) {
        finish(
          new Error(
            `Copilot WSL SQLite process exited before answering (code=${String(code)}, signal=${String(signal)})`
          )
        )
      }
    })
    child.send(request)
  })
}

/** Running-distro gate plus a killable helper process so a stalled share cannot block provider scans. */
export async function readCopilotWslSessionStoreParsedEvents(
  dbPath: string,
  timeoutMs: number = WSL_TRANSCRIPT_FS_SCAN_TIMEOUT_MS
): Promise<CopilotUsageParsedEvent[]> {
  if (!isWslUncPath(dbPath)) {
    return readCopilotSessionStoreParsedEventsFromDatabase(dbPath)
  }
  await admitWslTranscriptPath(dbPath)
  if (copilotWslSqliteReadInVitestWorker()) {
    return readCopilotSessionStoreParsedEventsFromDatabase(dbPath)
  }
  return readCopilotWslSessionStoreViaProcess(dbPath, timeoutMs)
}
