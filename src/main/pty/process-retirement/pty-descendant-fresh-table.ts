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
  (timeoutMs?: number): Promise<ProcessTableCapture>
  /** Time the reader may spend in process before giving ps its whole timeout; outer deadlines add it. Absent: none. */
  deadlineAllowanceMs?: (timeoutMs: number) => number
}

const DESCENDANT_PS_ARGS = ['-axo', 'pid=,ppid=,pgid=,tpgid=,stat=,lstart=']

export const readFreshProcessTable: ProcessTableReader = Object.assign(
  (timeoutMs?: number) => readFreshProcessTableOnce(timeoutMs),
  { deadlineAllowanceMs: inProcessDeadlineAllowanceMs }
)

/** Start times in UTC, for identities that must survive a time zone change. */
export const readFreshUtcProcessTable: ProcessTableReader = Object.assign(
  (timeoutMs?: number) => readFreshProcessTableOnce(timeoutMs, { TZ: 'UTC0' }),
  { deadlineAllowanceMs: inProcessDeadlineAllowanceMs }
)

async function readFreshProcessTableOnce(
  timeoutMs = DESCENDANT_SNAPSHOT_TIMEOUT_MS,
  zone?: { TZ: string }
): Promise<ProcessTableCapture> {
  // Stamp before ps starts so a capture-second PID cannot appear older after a clock rollover.
  const capturedAtMs = Date.now()
  // Pin lstart’s locale so delayed identity checks parse it consistently.
  const env = { ...process.env, LANG: 'C', LC_ALL: 'C', ...zone }
  // Registered now, so no native read submitted before this request serves it; a stalled one leaves ps its full timeout.
  const inProcess = await runPsInProcess(DESCENDANT_PS_ARGS, {
    env,
    timeoutMs: inProcessSliceMs(timeoutMs),
    callerRunsPs: true
  })
  if (inProcess?.stalled) {
    throw new Error('Process table helper stalled')
  }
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
