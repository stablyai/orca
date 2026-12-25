import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { admitProcessTreeKill } from './process-tree-kill-gate'
import {
  startWindowsTreeKill,
  trackedWindowsTreeKill,
  waitForWindowsTreeKill
} from './windows-tree-kill'

const PROBE_INTERVAL_MS = 25
const SUBPROCESS_TIMEOUT_MS = 2_000
const MAX_PS_OUTPUT_BYTES = 8 * 1024 * 1024
const GROUP_PS_ARGS = ['-axo', 'pgid=,state=']

type ProcessTableReader = (
  args: readonly string[],
  timeoutMs: number,
  maxOutputBytes: number
) => Promise<string | null>

let processTableReader: ProcessTableReader | null = null

/** The host can supply an in-process ps equivalent. A failed read never proves the group quiet. */
export function setPosixProcessTableReader(reader: ProcessTableReader | null): void {
  processTableReader = reader
}

/** POSIX children must be detached: signaling -pid targets the process group. */
export function signalProcessTree(child: ChildProcess, signal?: NodeJS.Signals): Promise<boolean> {
  if (!child.pid) {
    killRoot(child, signal)
    return Promise.resolve(true)
  }
  if (process.platform === 'win32') {
    // A tracked taskkill may have killed the root already; join its verdict before checking exit.
    const tracked = trackedWindowsTreeKill(child)
    if (tracked) {
      return waitForWindowsTreeKill(tracked)
    }
    // A reaped Windows PID can be reused; root exit alone does not prove descendants are gone.
    if (childProcessHasExited(child)) {
      killRoot(child, signal)
      return Promise.resolve(false)
    }
    return taskkillTree(child, child.pid, signal)
  }
  if (
    !admitProcessTreeKill({
      pid: child.pid,
      site: 'run-process-tree',
      scope: 'posix-process-group'
    })
  ) {
    // Refuse the group kill but still terminate the root through its handle.
    killRoot(child, signal)
    return Promise.resolve(false)
  }
  try {
    process.kill(-child.pid, signal)
    return Promise.resolve(true)
  } catch {
    return Promise.resolve(!processGroupExists(child.pid))
  }
}

export async function forceTerminateProcessTree(child: ChildProcess): Promise<boolean> {
  const signaled = await signalProcessTree(child, 'SIGKILL')
  if (!signaled) {
    return false
  }
  if (process.platform !== 'win32' && child.pid) {
    return waitForPosixProcessGroupQuiescence(child.pid)
  }
  return true
}

/** A stubbed child leaves both undefined; only a real code or signal proves exit. */
export function childProcessHasExited(
  child: Pick<ChildProcess, 'exitCode' | 'signalCode'>
): boolean {
  return (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null
}

function taskkillTree(
  child: ChildProcess,
  rootPid: number,
  signal?: NodeJS.Signals
): Promise<boolean> {
  if (
    !admitProcessTreeKill({ pid: rootPid, site: 'run-process-tree', scope: 'win-taskkill-tree' })
  ) {
    killRoot(child, signal)
    return Promise.resolve(false)
  }
  return waitForWindowsTreeKill(startWindowsTreeKill(child, rootPid, () => killRoot(child, signal)))
}

/** One process-table read: true only when the group is gone or every member is a zombie; a failed read proves nothing. */
export async function posixProcessGroupQuiet(processGroupId: number): Promise<boolean> {
  if (!processGroupExists(processGroupId)) {
    return true
  }
  const states = await readPosixProcessGroupStates(processGroupId)
  return states !== null && states.every((state) => state.startsWith('Z'))
}

async function waitForPosixProcessGroupQuiescence(processGroupId: number): Promise<boolean> {
  const deadline = Date.now() + SUBPROCESS_TIMEOUT_MS
  while (true) {
    if (!processGroupExists(processGroupId)) {
      return true
    }
    const states = await readPosixProcessGroupStates(processGroupId)
    if (
      states ? states.every((state) => state.startsWith('Z')) : !processGroupExists(processGroupId)
    ) {
      return true
    }
    if (Date.now() >= deadline) {
      return false
    }
    await new Promise<void>((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS))
  }
}

type GroupStates = Map<number, string[]>
let runningTableRead: Promise<GroupStates | null> | undefined
let queuedTableRead: Promise<GroupStates | null> | undefined

// One parse per shared read; each waiter looks up only its own group.
function indexGroupStates(output: string | null): GroupStates | null {
  if (output === null) {
    return null
  }
  const groups: GroupStates = new Map()
  for (const line of output.split('\n')) {
    const row = line.trim()
    if (!row) {
      continue
    }
    const match = row.match(/^(\d+)\s+(\S+)$/)
    if (!match) {
      return null
    }
    const id = Number(match[1])
    const states = groups.get(id)
    if (states) {
      states.push(match[2])
    } else {
      groups.set(id, [match[2]])
    }
  }
  // A full listing must include at least the reader, even when the target group has exited.
  return groups.size ? groups : null
}

function startTableRead(): Promise<GroupStates | null> {
  runningTableRead = readPosixProcessTable()
    .then(indexGroupStates)
    .finally(() => {
      runningTableRead = undefined
    })
  return runningTableRead
}

// Concurrent group waits share a table read, but only one that starts after they ask: an earlier snapshot can miss a newer group.
function readTableAfterNow(): Promise<GroupStates | null> {
  if (!runningTableRead) {
    return startTableRead()
  }
  queuedTableRead ??= runningTableRead.then(() => {
    queuedTableRead = undefined
    return startTableRead()
  })
  return queuedTableRead
}

function readPosixProcessGroupStates(processGroupId: number): Promise<string[] | null> {
  return readTableAfterNow().then((groups) => (groups ? (groups.get(processGroupId) ?? []) : null))
}

async function readPosixProcessTable(): Promise<string | null> {
  if (processTableReader) {
    try {
      return await processTableReader(GROUP_PS_ARGS, SUBPROCESS_TIMEOUT_MS, MAX_PS_OUTPUT_BYTES)
    } catch {
      return null
    }
  }
  return new Promise((resolve) => {
    let probe: ChildProcess
    try {
      probe = nodeSpawn('ps', GROUP_PS_ARGS, {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        shell: false
      })
    } catch {
      resolve(null)
      return
    }
    let output = ''
    let truncated = false
    let settled = false
    const finish = (table: string | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(table)
    }
    probe.stdout?.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString()
      if (output.length + text.length > MAX_PS_OUTPUT_BYTES) {
        truncated = true
        return
      }
      output += text
    })
    probe.stdout?.on('error', () => {})
    probe.once('error', () => finish(null))
    probe.once('close', (code) => {
      if (code !== 0 || truncated) {
        finish(null)
        return
      }
      finish(output)
    })
    const timer = setTimeout(() => {
      probe.kill()
      finish(null)
    }, SUBPROCESS_TIMEOUT_MS)
    timer.unref?.()
  })
}

export function processGroupExists(processGroupId: number): boolean {
  try {
    process.kill(-processGroupId, 0)
    return true
  } catch (error) {
    return !(
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ESRCH'
    )
  }
}

function killRoot(child: ChildProcess, signal?: NodeJS.Signals): void {
  try {
    child.kill(signal)
  } catch {
    /* already gone */
  }
}
