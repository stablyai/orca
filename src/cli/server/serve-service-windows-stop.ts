import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { RuntimeClientError } from '../runtime/connection/types'
import { tryReadMetadata } from '../runtime/profile/metadata'
import {
  clearServeStopRequest,
  requestServeStop,
  SERVE_STOP_ASK_WAIT_MS
} from '../runtime/serve/supervision/serve-stop-signals'
import {
  readWindowsProcessRowsWithCim,
  type WindowsCimProcessRow
} from '../../shared/process-observation/tables/windows-process-table-cim-scan'
import { isProcessAlive } from '../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import type { ServeServiceRun } from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import type { WindowsServeTaskSpec } from './serve-service-windows'
import {
  createdAfter,
  disableWindowsTask,
  enableWindowsTaskIfItFails
} from './serve-service-windows-task'

const KILL_WAIT_MS = 10_000
/** A command can wait out a loaded machine; the scan's own bound suits the app's polling. */
const SCAN_TIMEOUT_MS = 30_000
const POLL_MS = 500

/** The native `orca.exe` launcher and the supervisor it starts both run with these arguments. */
function isSupervising(row: WindowsCimProcessRow): boolean {
  return /(^|\s)serve(\s|$)/.test(row.command) && /(^|\s)--supervise(\s|$)/.test(row.command)
}

/** cmd.exe running the script itself, not a command line that only mentions it. */
function runsScript(row: WindowsCimProcessRow, script: string): boolean {
  const command = row.command.toLowerCase().replace(/["\s]+$/, '')
  return (
    row.name.toLowerCase() === 'cmd.exe' &&
    command.endsWith(script) &&
    /\s\/c\s+"*$/.test(command.slice(0, -script.length))
  )
}

/**
 * `task`: the processes of one profile's task, parents first: the script's cmd.exe, the launcher and supervisor under
 * it, and the server the profile's runtime metadata names. Not the terminal daemon, which is meant to outlive the server.
 * `orphaned`: a supervisor whose script is gone, found through that metadata alone. It is only ever asked to stop,
 * never ended: the metadata can be stale and its process number taken by another profile's server.
 */
export function windowsServeTaskProcesses(
  rows: WindowsCimProcessRow[],
  scriptPath: string,
  serverPid: number | null
): { task: number[]; orphaned: number[] } {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const script = scriptPath.toLowerCase()
  const scripts = rows.filter((row) => runsScript(row, script))
  const chain: WindowsCimProcessRow[] = []
  let level = scripts
  while (level.length > 0) {
    const parents = new Set(level.map((row) => row.pid))
    level = rows.filter(
      (row) => parents.has(row.ppid) && isSupervising(row) && !chain.includes(row)
    )
    chain.push(...level)
  }
  const server = serverPid === null ? undefined : byPid.get(serverPid)
  const owned = server && chain.some((row) => row.pid === server.ppid) ? [server] : []
  const task = [...new Set([...scripts, ...chain, ...owned].map((row) => row.pid))]
  const orphaned: number[] = []
  let up = server && chain.length === 0 ? byPid.get(server.ppid) : undefined
  while (server && up && isSupervising(up) && !orphaned.includes(up.pid)) {
    orphaned.unshift(up.pid)
    up = byPid.get(up.ppid)
  }
  return { task, orphaned: server && orphaned.length > 0 ? [...orphaned, server.pid] : [] }
}

/** The built CLI cannot load the app's process-table reader under src/main, which electron-vite bundles. */
async function taskProcesses(
  spec: WindowsServeTaskSpec,
  run: ServeServiceRun,
  userDataPath: string
): Promise<ReturnType<typeof windowsServeTaskProcesses>> {
  let rows: WindowsCimProcessRow[]
  try {
    rows = await readWindowsProcessRowsWithCim(SCAN_TIMEOUT_MS)
  } catch (error) {
    throw new RuntimeClientError(
      'service_manager_failed',
      `Could not read the process table to stop ${spec.name}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  const metadata = tryReadMetadata(userDataPath)
  const found = windowsServeTaskProcesses(rows, spec.launchScript.path, metadata?.pid ?? null)
  // Stale metadata can hold a number that another profile's server has since taken.
  if (
    metadata &&
    found.orphaned.length > 0 &&
    (await createdAfter(run, metadata.pid, metadata.startedAt))
  ) {
    return { ...found, orphaned: [] }
  }
  return found
}

/** Polls by process number; a number reused meanwhile only makes the wait longer. */
async function waitUntilGone(pids: number[], waitMs: number): Promise<number[]> {
  const until = Date.now() + waitMs
  let left = pids.filter(isProcessAlive)
  while (left.length > 0 && Date.now() < until) {
    await new Promise((resolveWait) => setTimeout(resolveWait, POLL_MS))
    left = left.filter(isProcessAlive)
  }
  return left
}

/**
 * Stops the server a task started, which `schtasks /End` does not: it ends only the task's console host. The
 * supervisor is asked first and stops its server as on SIGTERM; what is left of the task after 30 s is ended by
 * process number, parents first.
 */
export async function stopWindowsServeTask(
  spec: WindowsServeTaskSpec,
  run: ServeServiceRun,
  userDataPath: string
): Promise<void> {
  // Disabled before the process table is read, so the five-minute trigger cannot start a copy the read misses.
  await disableWindowsTask(run, spec.name)
  try {
    await enableWindowsTaskIfItFails(run, spec.name, async () => {
      const running = await taskProcesses(spec, run, userDataPath)
      const asked = [...running.task, ...running.orphaned]
      if (asked.length === 0) {
        return
      }
      requestServeStop(userDataPath)
      if ((await waitUntilGone(asked, SERVE_STOP_ASK_WAIT_MS)).length === 0) {
        return
      }
      // Read again so only what still matches is ended, never a process that took a freed number.
      const left = await taskProcesses(spec, run, userDataPath)
      for (const pid of left.task) {
        await run(windowsSystem32Binary('taskkill.exe'), ['/PID', String(pid), '/F'])
      }
      const stuck = await waitUntilGone([...left.task, ...left.orphaned], KILL_WAIT_MS)
      if (stuck.length > 0) {
        throw new RuntimeClientError(
          'service_manager_failed',
          `The server of ${spec.name} did not stop (process ${stuck.join(', ')}). End it, then run the command again.`
        )
      }
    })
  } finally {
    clearServeStopRequest(userDataPath)
    await run(windowsSystem32Binary('schtasks.exe'), ['/End', '/TN', spec.name])
  }
}
