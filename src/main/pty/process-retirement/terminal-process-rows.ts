/** Limit ps to the pane's terminal so launch paste avoids whole-machine scans that take seconds on loaded hosts. */

import { runProcess } from '@orca/process-host'
import { monotonicNow } from '../../../shared/concurrency/deadline-settle-notifier'
import {
  inProcessSliceMs,
  runPsInProcess
} from '../../../shared/process-observation/darwin/libproc-process-table'
import {
  parseShellForegroundRows,
  type ProcessTableRow
} from '../../../shared/process-observation/tables/process-table-snapshot'
import { psLocaleEnvironment } from '../../../shared/process-observation/tables/ps-locale-environment'
import { launchPlainProcessSpecOnPosixWorker } from '../../git/command-runner/process-capture/process-spec-worker-launch'
import {
  whenSpawnWorkerReady,
  WorkerThreadChildProcessHost
} from '../../worker-thread-child-process/worker-thread-child-process'

let groupProbeHost: WorkerThreadChildProcessHost | undefined
const PS_TIMEOUT_MS = 3_000
const PS_MAX_OUTPUT_BYTES = 256 * 1024
export async function readTerminalPs(
  args: readonly string[],
  timeoutMs = PS_TIMEOUT_MS,
  shutdown?: { deadline: number; maxOutputBytes: number }
): Promise<string | null> {
  try {
    const env = psLocaleEnvironment()
    const maxOutputBytes = shutdown?.maxOutputBytes ?? PS_MAX_OUTPUT_BYTES
    // Shutdown cannot queue behind the interactive ps budget if the native pool stalls.
    let result = await runPsInProcess(args, {
      env,
      freshArgv: true,
      timeoutMs: shutdown ? inProcessSliceMs(timeoutMs) : timeoutMs,
      callerRunsPs: !!shutdown,
      maxOutputBytes
    })
    if (!result || (shutdown && result.timedOut)) {
      // The shared worker may itself be blocked launching an unrelated process.
      const host = shutdown ? (groupProbeHost ??= new WorkerThreadChildProcessHost()) : undefined
      if (host) {
        await whenSpawnWorkerReady(host)
      }
      const remaining = shutdown ? Math.ceil(shutdown.deadline - monotonicNow()) : timeoutMs
      if (shutdown && remaining <= 0) {
        return null
      }
      result = await runProcess({
        program: 'ps',
        args,
        env,
        timeoutMs: remaining,
        launch: host
          ? (spec, capture) => launchPlainProcessSpecOnPosixWorker(spec, capture, host)
          : undefined,
        maxOutputBytes
      })
    }
    return result.code === 0 && !result.timedOut && !result.outputTruncated && !result.signal
      ? result.stdout
      : null
  } catch {
    return null
  }
}

export function normalizePtyTty(tty: string): string | null {
  const value = tty.trim().replace(/^\/dev\//, '')
  return /^[a-zA-Z0-9_/-]+$/.test(value) && !['-', 'console'].includes(value) ? value : null
}

// Keyed by snapshot array identity, so every new capture regroups even when a TTY name is reused.
const snapshotRowsByTty = new WeakMap<
  readonly ProcessTableRow[],
  ReadonlyMap<string, readonly ProcessTableRow[]>
>()

/** Group a shared snapshot by normalized TTY once per capture, so each pane's display read is a lookup rather than
 * a pass over every unrelated row. Rows keep capture order; rows without a valid TTY belong to no pane. */
export function getSnapshotRowsOnTty(
  rows: readonly ProcessTableRow[],
  tty: string
): readonly ProcessTableRow[] {
  let byTty = snapshotRowsByTty.get(rows)
  if (!byTty) {
    const grouped = new Map<string, ProcessTableRow[]>()
    for (const row of rows) {
      const key = normalizePtyTty(row.tty ?? '')
      if (key) {
        const bucket = grouped.get(key)
        if (bucket) {
          bucket.push(row)
        } else {
          grouped.set(key, [row])
        }
      }
    }
    snapshotRowsByTty.set(rows, grouped)
    byTty = grouped
  }
  return byTty.get(tty) ?? []
}

export async function readTerminalTty(
  rootPid: number,
  timeoutMs = PS_TIMEOUT_MS
): Promise<string | null> {
  const output = await readTerminalPs(['-o', 'tty=', '-p', String(rootPid)], timeoutMs)
  return output === null ? null : normalizePtyTty(output)
}

/** A container's private pts/N reuses the host's terminal number while its processes keep their own session, so
 * ps -t lists them beside the terminal's own (#39488). Strip the sid column ps prefixes and keep only the anchor
 * process's session; a missing anchor row keeps every row. */
function parseTerminalSessionRows(stdout: string, anchorPid: number): ProcessTableRow[] {
  const sidByPid = new Map<number, number>()
  const body = stdout
    .split(/\r?\n/)
    .map((line) => {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
      if (!match) {
        return line.trim()
      }
      sidByPid.set(Number(match[2]), Number(match[1]))
      return `${match[2]} ${match[3]}`
    })
    .join('\n')
  const rows = parseShellForegroundRows(body, { strict: true })
  const anchorSid = sidByPid.get(anchorPid)
  return anchorSid === undefined ? rows : rows.filter((row) => sidByPid.get(row.pid) === anchorSid)
}

export async function readPtyTerminalRows(
  tty: string,
  anchorPid: number,
  timeoutMs = PS_TIMEOUT_MS
): Promise<ProcessTableRow[] | null> {
  const normalized = normalizePtyTty(tty)
  if (!normalized || timeoutMs <= 0) {
    return null
  }
  // macOS ps has no sid keyword.
  const withSid = process.platform === 'linux'
  const stdout = await readTerminalPs(
    [
      '-ww',
      '-o',
      withSid
        ? 'sid=,pid=,ppid=,pgid=,tpgid=,stat=,command='
        : 'pid=,ppid=,pgid=,tpgid=,stat=,command=',
      '-t',
      normalized
    ],
    timeoutMs
  )
  try {
    if (stdout === null) {
      return null
    }
    return withSid
      ? parseTerminalSessionRows(stdout, anchorPid)
      : parseShellForegroundRows(stdout, { strict: true })
  } catch {
    return null
  }
}

/** Old owners expose only a root PID; rediscover its current terminal on every read. */
export async function readTerminalProcessRows(rootPid: number): Promise<ProcessTableRow[] | null> {
  const deadline = Date.now() + PS_TIMEOUT_MS
  const tty = await readTerminalTty(rootPid, deadline - Date.now())
  const rows = tty ? await readPtyTerminalRows(tty, rootPid, deadline - Date.now()) : null
  if (!rows?.some((row) => row.pid === rootPid) || Date.now() >= deadline) {
    return null
  }
  return (await readTerminalTty(rootPid, deadline - Date.now())) === tty ? rows : null
}
