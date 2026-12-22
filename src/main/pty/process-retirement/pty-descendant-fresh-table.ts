import { execFile } from 'node:child_process'
import {
  inProcessDeadlineAllowanceMs,
  inProcessSliceMs,
  runPsInProcess
} from '../../../shared/process-observation/darwin/libproc-process-table'
import { parseProcessTable, type ProcessTableRow } from './pty-process-table-parser'

export const DESCENDANT_SNAPSHOT_TIMEOUT_MS = 1_000
// Busy hosts can exceed execFile’s 1MB default; truncated output would omit descendants.
const PS_MAX_BUFFER_BYTES = 32 * 1024 * 1024

export type ProcessTableCapture = {
  rows: ProcessTableRow[]
  /** Start boundary of the scan that produced rows, never a later consumer's time. */
  capturedAtMs: number
}

export type ProcessTableReader = {
  (timeoutMs?: number, nativeBudgetMs?: number): Promise<ProcessTableCapture>
  /** Decide once, before a scan can be queued. Recovery must not spend time the caller never reserved. */
  nativeBudgetMs?: (timeoutMs: number) => number
  verificationMs?: number
}

const DESCENDANT_PS_ARGS = ['-axo', 'pid=,ppid=,pgid=,tpgid=,stat=,lstart=']

export const readFreshProcessTable: ProcessTableReader = Object.assign(readFreshProcessTableOnce, {
  nativeBudgetMs: inProcessDeadlineAllowanceMs
})

async function readFreshProcessTableOnce(
  timeoutMs = DESCENDANT_SNAPSHOT_TIMEOUT_MS,
  nativeBudgetMs = inProcessSliceMs(timeoutMs)
): Promise<ProcessTableCapture> {
  // Stamp before ps starts so a capture-second PID cannot appear older after a clock rollover.
  const capturedAtMs = Date.now()
  // Pin lstart’s locale so delayed identity checks parse it consistently.
  const env = { ...process.env, LANG: 'C', LC_ALL: 'C' }
  // Registered now, so no native read submitted before this request serves it; a stalled one leaves ps its full timeout.
  const inProcess =
    nativeBudgetMs > 0
      ? await runPsInProcess(DESCENDANT_PS_ARGS, {
          env,
          timeoutMs: nativeBudgetMs,
          callerRunsPs: true
        })
      : null
  if (inProcess && !inProcess.timedOut) {
    return { rows: parseProcessTable(inProcess.stdout, { stat: true }), capturedAtMs }
  }
  const options = { maxBuffer: PS_MAX_BUFFER_BYTES, timeout: timeoutMs, env }
  return new Promise((resolve, reject) => {
    execFile('ps', DESCENDANT_PS_ARGS, { ...options, killSignal: 'SIGKILL' }, (error, stdout) => {
      try {
        if (error) {
          throw error
        }
        resolve({ rows: parseProcessTable(stdout, { stat: true }), capturedAtMs })
      } catch (failure) {
        reject(failure)
      }
    })
  })
}
