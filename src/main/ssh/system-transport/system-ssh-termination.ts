import type { ChildProcess } from 'node:child_process'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import {
  captureDescendantSnapshot,
  liveIdentityMatches,
  readProcessTable,
  readProcessTableBeforeDeadline,
  sendDescendantSignal
} from '../../pty/process-retirement/pty-descendant-termination'
import { DESCENDANT_SNAPSHOT_TIMEOUT_MS } from '../../pty/process-retirement/pty-descendant-fresh-table'
import type { ProcessTableRow } from '../../pty/process-retirement/pty-process-table-parser'
import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from '../../windows/windows-process-table'
import {
  terminateWindowsProcessTreeMembers,
  windowsProcessDescendants
} from '../../windows/windows-process-tree-identity'
import { killProcess } from './system-ssh-operation-lifecycle'

// Date.now() can trail kernel creation times by one 15.6 ms clock tick, dating a proxy after the kill.
const WINDOWS_CLOCK_LAG_MS = 16

const awaitingSnapshot = new Set<ChildProcess>()
const windowsProxySweeps = new Set<Promise<void>>()
let exitHookInstalled = false

// Orca can exit before a pending snapshot resolves; never drop the SIGTERM it owes.
function sigtermAwaitingSnapshotOnExit(): void {
  for (const proc of awaitingSnapshot) {
    killProcess(proc)
  }
}

/**
 * SIGTERM an Orca-owned system ssh. OpenSSH installs its SIGTERM handler only when the session starts, so a signal death
 * during connect/auth skips ssh_kill_proxy_command and orphans the ProxyCommand/ProxyJump child. Snapshot ssh's
 * descendants first and hang them up only after such a death: a handled exit already cleaned up, and a ControlPersist
 * master's proxy stays this ssh's child.
 */
export function terminateSystemSsh(proc: ChildProcess): void {
  if (childProcessHasExited(proc) || proc.killed || awaitingSnapshot.has(proc)) {
    return
  }
  const pid = proc.pid
  if (!pid) {
    killProcess(proc)
    return
  }
  if (process.platform === 'win32') {
    const sweep = terminateWindowsSystemSsh(proc, pid).finally(() =>
      windowsProxySweeps.delete(sweep)
    )
    windowsProxySweeps.add(sweep)
    return
  }
  awaitingSnapshot.add(proc)
  if (!exitHookInstalled) {
    exitHookInstalled = true
    process.once('exit', sigtermAwaitingSnapshotOnExit)
  }
  void captureDescendantSnapshot(pid).then((snapshot) => {
    awaitingSnapshot.delete(proc)
    if (childProcessHasExited(proc)) {
      return
    }
    const descendants = snapshot?.descendants ?? []
    if (descendants.length > 0) {
      proc.once('exit', (_code, signal) => {
        if (signal !== null) {
          void hangUpOrphanedDescendants(descendants)
        }
      })
    }
    killProcess(proc)
  })
}

/** SIGTERM an ssh trusted to end its own proxy; Windows never runs its handler, so end the proxy too there. */
export function signalSystemSsh(proc: ChildProcess): boolean {
  if (process.platform === 'win32') {
    terminateSystemSsh(proc)
    return true
  }
  return proc.kill('SIGTERM')
}

/** Orca must not exit first: each sweep's ssh is already dead, so nothing else would end its proxy. */
export function pendingSystemSshProxySweeps(): Promise<void>[] {
  return [...windowsProxySweeps]
}

/** TerminateProcess skips ssh_kill_proxy_command, and a surviving `ssh -W` can hold the remote session open. */
async function terminateWindowsSystemSsh(proc: ChildProcess, pid: number): Promise<void> {
  const skip = (reason: string, ...details: unknown[]): void =>
    console.warn(`[ssh] Left any proxy of ended ssh (pid ${pid}) running: ${reason}`, ...details)
  const born = readWindowsProcessCreationTime(pid)
  // Root first: it can start no more proxies, and Windows keeps its pid as their parent.
  killProcess(proc)
  // `proc` holds its handle until 'exit', so a later owner's children are born after this.
  const killedAtMs = Date.now()
  if (born === null) {
    skip('the native process reader is missing or could not read its creation time')
    return
  }
  const root = { pid, born }
  let rows: WindowsProcessIdentityRow[]
  try {
    rows = await readWindowsProcessIdentityTableFresh()
  } catch (error) {
    skip('the process table is unreadable', error)
    return
  }
  const descendants = windowsProcessDescendants(
    rows,
    root,
    false,
    killedAtMs + WINDOWS_CLOCK_LAG_MS
  )
  if (!descendants) {
    skip('its pid was reused')
    return
  }
  const proxyPids = new Set(rows.filter((row) => isProxyProcess(row, pid)).map((row) => row.pid))
  const members = descendants.filter((member) => proxyPids.has(member.pid))
  if (members.length > 0 && terminateWindowsProcessTreeMembers({ root, members }) === null) {
    skip('the native terminate export is missing')
  }
}

/** The proxy ssh started, or a further ssh hop; a proxy script's other children may outlive the connection. */
function isProxyProcess({ ppid, name }: WindowsProcessIdentityRow, sshPid: number): boolean {
  const image = name.toLowerCase()
  // ssh's console host also serves the helpers that stay.
  return image === 'ssh.exe' || (ppid === sshPid && image !== 'conhost.exe')
}

async function hangUpOrphanedDescendants(descendants: readonly ProcessTableRow[]): Promise<void> {
  const capture = await readProcessTableBeforeDeadline(
    readProcessTable,
    DESCENDANT_SNAPSHOT_TIMEOUT_MS
  )
  if (!capture) {
    return
  }
  for (const row of liveIdentityMatches(descendants, capture.rows)) {
    // OpenSSH's own proxy cleanup signal.
    sendDescendantSignal(row.pid, 'SIGHUP')
  }
}
