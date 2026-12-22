import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const POLL_MS = 200
const SIGKILL_SETTLE_MS = 1000
// Linux derives lstart from uptime, so it can drift by a second between reads.
const START_TIME_TOLERANCE_MS = 2000

function readProcessTable() {
  let output
  try {
    output = execFileSync('ps', ['-Awwo', 'pid=,ppid=,pgid=,stat=,lstart='], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      maxBuffer: 16 * 1024 * 1024
    })
  } catch {
    return null
  }
  const table = new Map()
  for (const line of output.split('\n')) {
    const [pid, ppid, pgid, stat, ...started] = line.trim().split(/\s+/)
    if (started.length > 0 && !stat.startsWith('Z')) {
      table.set(Number(pid), {
        ppid: Number(ppid),
        pgid: Number(pgid),
        startedAt: Date.parse(started.join(' '))
      })
    }
  }
  return table
}

export function signalProcess(pid, signal, kill = process.kill) {
  try {
    kill(pid, signal)
  } catch (error) {
    // EPERM: macOS terminals run under a root-owned login, which exits with its pty.
    if (error?.code !== 'ESRCH' && error?.code !== 'EPERM') {
      throw error
    }
  }
}

/** Follows a POSIX process tree, including descendants that left its process group (the terminal daemon). */
export function trackProcessTree(rootPid) {
  const tracked = new Map()

  // Returns the live members, or null when the process table is unreadable.
  const refresh = () => {
    const table = readProcessTable()
    if (!table) {
      return null
    }
    for (const [pid, startedAt] of tracked) {
      const current = table.get(pid)
      if (!current || Math.abs(current.startedAt - startedAt) > START_TIME_TOLERANCE_MS) {
        tracked.delete(pid)
      }
    }
    let grew = true
    while (grew) {
      grew = false
      for (const [pid, { ppid, pgid, startedAt }] of table) {
        const belongs = pid === rootPid || pgid === rootPid || tracked.has(ppid)
        if (belongs && pid !== process.pid && !tracked.has(pid)) {
          tracked.set(pid, startedAt)
          grew = true
        }
      }
    }
    return [...tracked.keys()]
  }

  const waitUntilGone = async (timeoutMs) => {
    const deadline = Date.now() + timeoutMs
    while (refresh()?.length !== 0) {
      if (Date.now() >= deadline) {
        return false
      }
      await delay(POLL_MS)
    }
    return true
  }

  return {
    refresh,
    /** Resolves once the tree is gone, sending SIGKILL to whatever outlives the grace period. */
    async drain(graceMs) {
      if (await waitUntilGone(graceMs)) {
        return
      }
      signalProcess(-rootPid, 'SIGKILL')
      for (const pid of refresh() ?? tracked.keys()) {
        signalProcess(pid, 'SIGKILL')
      }
      await waitUntilGone(SIGKILL_SETTLE_MS)
    }
  }
}
