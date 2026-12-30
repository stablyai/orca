/** Limit ps to the pane's terminal so launch paste avoids whole-machine scans that take seconds on loaded hosts. */

import { runProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { loadLibprocAddon } from '#shared/process-observation/darwin/libproc-addon'
import { hasNativeReadSlot } from '#shared/process-observation/darwin/libproc-native-reads'
import { monotonicNow } from '#shared/concurrency/deadline-settle-notifier'
import {
  inProcessSliceMs,
  runPsInProcess
} from '#shared/process-observation/darwin/libproc-process-table'
import {
  skipWhitespace,
  trimEndWhitespace
} from '#shared/process-observation/tables/process-table-scan'
import {
  parseShellForegroundRows,
  type ProcessTableRow
} from '#shared/process-observation/tables/process-table-snapshot'
import { psLocaleEnvironment } from '#shared/process-observation/tables/ps-locale-environment'

const PS_TIMEOUT_MS = 3_000
const PS_MAX_OUTPUT_BYTES = 256 * 1024
export async function readTerminalPs(
  args: readonly string[],
  timeoutMs = PS_TIMEOUT_MS,
  shutdown?: {
    deadline: number
    maxOutputBytes: number
    prepareLaunch: (deadline: number) => Promise<ProcessSpec['launch'] | null>
  }
): Promise<string | null> {
  try {
    const env = psLocaleEnvironment()
    const maxOutputBytes = shutdown?.maxOutputBytes ?? PS_MAX_OUTPUT_BYTES
    if (shutdown && !hasNativeReadSlot() && loadLibprocAddon()?.isOutOfProcessHelper) {
      return null
    }
    // A short shutdown deadline must not start a pool-wide cooldown during a burst.
    let result =
      shutdown && !hasNativeReadSlot()
        ? null
        : await runPsInProcess(args, {
            env,
            freshArgv: true,
            timeoutMs: shutdown ? inProcessSliceMs(timeoutMs) : timeoutMs,
            callerRunsPs: !!shutdown,
            maxOutputBytes
          })
    if (result?.stalled) {
      return null
    }
    if (!result || (shutdown && result.timedOut)) {
      const launch = shutdown ? await shutdown.prepareLaunch(shutdown.deadline) : undefined
      const remaining = shutdown ? Math.ceil(shutdown.deadline - monotonicNow()) : timeoutMs
      if (launch === null || (shutdown && remaining <= 0)) {
        return null
      }
      result = await runProcess({
        program: 'ps',
        args,
        env,
        timeoutMs: remaining,
        launch,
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
  const rawStart = skipWhitespace(tty, 0, tty.length)
  const end = trimEndWhitespace(tty, rawStart, tty.length)
  if (rawStart >= end) {
    return null
  }
  const start =
    end - rawStart >= 5 &&
    tty.charCodeAt(rawStart) === 0x2f &&
    tty.charCodeAt(rawStart + 1) === 0x64 &&
    tty.charCodeAt(rawStart + 2) === 0x65 &&
    tty.charCodeAt(rawStart + 3) === 0x76 &&
    tty.charCodeAt(rawStart + 4) === 0x2f
      ? rawStart + 5
      : rawStart
  if (start >= end) {
    return null
  }
  for (let i = start; i < end; i++) {
    const c = tty.charCodeAt(i)
    if (!(
      (c >= 0x61 && c <= 0x7a) ||
      (c >= 0x41 && c <= 0x5a) ||
      (c >= 0x30 && c <= 0x39) ||
      c === 0x5f ||
      c === 0x2f ||
      c === 0x2d
    )) {
      return null
    }
  }
  const value = start === 0 && end === tty.length ? tty : tty.slice(start, end)
  return value !== '-' && value !== 'console' ? value : null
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
