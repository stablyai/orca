import type { ChildProcess } from 'node:child_process'
import {
  childProcessHasExited,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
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
  readWindowsProcessIdentityTableFresh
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

/** SIGTERM an ssh trusted to end its own proxy; Windows never runs its handler, so end the whole tree there. */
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
  const born = readWindowsProcessCreationTime(pid)
  if (born === null) {
    await signalProcessTree(proc)
    return
  }
  // Root first: it can start no more proxies, and Windows keeps its pid as their parent.
  killProcess(proc)
  // `proc` holds its handle until 'exit', so a later owner's children are born after this.
  const killedAtMs = Date.now()
  const root = { pid, born }
  const rows = await readWindowsProcessIdentityTableFresh().catch((error: unknown) => {
    console.warn(`[ssh] Could not check ended ssh (pid ${pid}) for a leftover proxy:`, error)
    return null
  })
  const members =
    rows && windowsProcessDescendants(rows, root, false, killedAtMs + WINDOWS_CLOCK_LAG_MS)
  if (members) {
    terminateWindowsProcessTreeMembers({ root, members })
  }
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
