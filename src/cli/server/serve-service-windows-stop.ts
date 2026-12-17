import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { RuntimeClientError } from '../runtime/connection/types'
import { tryReadMetadata } from '../runtime/profile/metadata'
import {
  clearServeStopRequest,
  requestServeStop
} from '../runtime/serve/supervision/serve-stop-signals'
import {
  readWindowsProcessRowsWithCim,
  type WindowsCimProcessRow
} from '../../shared/process-observation/tables/windows-process-table-cim-scan'
import { isProcessAlive } from '../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import type { ServeServiceRun } from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import type { WindowsServeTaskSpec } from './serve-service-windows'

const ASK_WAIT_MS = 30_000
const KILL_WAIT_MS = 10_000
const POLL_MS = 500

/** The native `orca.exe` launcher and the supervisor it starts both run with these arguments. */
function isSupervising(row: WindowsCimProcessRow): boolean {
  return /(^|\s)serve(\s|$)/.test(row.command) && /(^|\s)--supervise(\s|$)/.test(row.command)
}

/**
 * The processes of one profile's task, parents first: the script's cmd.exe, the launcher and supervisor under it,
 * and the server the profile's runtime metadata names. Not the terminal daemon, which is meant to outlive the server.
 */
export function windowsServeTaskProcesses(
  rows: WindowsCimProcessRow[],
  scriptPath: string,
  serverPid: number | null
): number[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const script = scriptPath.toLowerCase()
  const scripts = rows.filter(
    (row) => row.name.toLowerCase() === 'cmd.exe' && row.command.toLowerCase().includes(script)
  )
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
  // A supervisor whose script is gone is found from the server the profile's runtime metadata names.
  let up = server && chain.length === 0 ? byPid.get(server.ppid) : undefined
  while (up && isSupervising(up) && !chain.includes(up)) {
    chain.unshift(up)
    up = byPid.get(up.ppid)
  }
  const owned =
    server && !chain.includes(server) && chain.some((row) => row.pid === server.ppid)
      ? [server]
      : []
  return [...scripts, ...chain, ...owned].map((row) => row.pid)
}

/** The built CLI cannot load the app's process-table reader under src/main, which electron-vite bundles. */
async function taskProcesses(spec: WindowsServeTaskSpec, userDataPath: string): Promise<number[]> {
  let rows: WindowsCimProcessRow[]
  try {
    rows = await readWindowsProcessRowsWithCim()
  } catch (error) {
    throw new RuntimeClientError(
      'service_manager_failed',
      `Could not read the process table to stop ${spec.name}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  const serverPid = tryReadMetadata(userDataPath)?.pid ?? null
  return windowsServeTaskProcesses(rows, spec.launchScript.path, serverPid)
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
 * supervisor is asked first and stops its server as on SIGTERM; what is left after 30 s is ended by process number,
 * parents first. The task is disabled meanwhile so its five-minute trigger starts no copy.
 */
export async function stopWindowsServeTask(
  spec: WindowsServeTaskSpec,
  run: ServeServiceRun,
  userDataPath: string
): Promise<void> {
  const schtasks = windowsSystem32Binary('schtasks.exe')
  const running = await taskProcesses(spec, userDataPath)
  await run(schtasks, ['/Change', '/TN', spec.name, '/DISABLE'])
  try {
    if (running.length === 0) {
      return
    }
    requestServeStop(userDataPath)
    if ((await waitUntilGone(running, ASK_WAIT_MS)).length === 0) {
      return
    }
    // Read again so only what still matches is ended, never a process that took a freed number.
    const left = await taskProcesses(spec, userDataPath)
    for (const pid of left) {
      await run(windowsSystem32Binary('taskkill.exe'), ['/PID', String(pid), '/F'])
    }
    const stuck = await waitUntilGone(left, KILL_WAIT_MS)
    if (stuck.length > 0) {
      throw new RuntimeClientError(
        'service_manager_failed',
        `The server of ${spec.name} did not stop (process ${stuck.join(', ')}).`
      )
    }
  } finally {
    clearServeStopRequest(userDataPath)
    await run(schtasks, ['/End', '/TN', spec.name])
  }
}
