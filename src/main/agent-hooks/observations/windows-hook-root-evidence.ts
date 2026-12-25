import type {
  HookPaneProcessIo,
  HookRootEvidenceReader
} from '../../../shared/agent-hook-listener/presence/hook-process-root-evidence'
import {
  readWindowsProcessIdentityTable,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from '../../windows/windows-process-table'
import { readWindowsConsoleAttachedProcessIds } from '../../providers/foreground/windows/console-attached-processes'
import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { WindowsPaneConsoleMemory } from './windows-pane-console-memory'

const consoleReads = new PrioritySemaphore(4)

const indexes = new WeakMap<WindowsProcessIdentityRow[], Map<number, WindowsProcessIdentityRow>>()

function indexRows(rows: WindowsProcessIdentityRow[]): Map<number, WindowsProcessIdentityRow> {
  let index = indexes.get(rows)
  if (!index) {
    index = new Map(rows.map((row) => [row.pid, row]))
    indexes.set(rows, index)
  }
  return index
}

// Git Bash alone puts three shells between a pane's launched process and what the user runs in it.
const MAX_SHELL_DEPTH = 16

type PaneMembership = 'member' | 'outside' | 'unknown'

/** Whether the sender is the pane's own process or runs under it through nothing but shells; any
 *  other program between them, such as another agent, makes the sender that program's. Unknown when
 *  a link is gone: Git Bash exits the process a script was started from. */
function membershipInPane(
  rows: ReadonlyMap<number, WindowsProcessIdentityRow>,
  sender: WindowsProcessIdentityRow,
  rootPid: number
): PaneMembership {
  let row = sender
  for (let depth = 0; depth <= MAX_SHELL_DEPTH; depth++) {
    if (!row.creationTimeMs) {
      return 'unknown'
    }
    if (row.pid === rootPid) {
      return 'member'
    }
    const parent = rows.get(row.ppid)
    // A parent younger than its child holds a reused PID.
    if (!parent || (parent.creationTimeMs && parent.creationTimeMs > row.creationTimeMs)) {
      return 'unknown'
    }
    const launchedByRoot = row === sender && parent.pid === rootPid
    if (!launchedByRoot && !isShellProcess(parent.name)) {
      return 'outside'
    }
    row = parent
  }
  return 'outside'
}

function runsUnder(
  rows: ReadonlyMap<number, WindowsProcessIdentityRow>,
  child: WindowsProcessIdentityRow,
  ancestorPid: number
): boolean {
  let row: WindowsProcessIdentityRow | undefined = child
  for (let depth = 0; row && depth <= MAX_SHELL_DEPTH; depth++) {
    if (row.pid === ancestorPid) {
      return true
    }
    row = rows.get(row.ppid)
  }
  return false
}

/** Whether a process descends from one older than the pane, and so cannot have inherited its
 *  console. False when a link is gone. */
function startedOutsidePane(
  rows: ReadonlyMap<number, WindowsProcessIdentityRow>,
  process: WindowsProcessIdentityRow,
  rootPid: number
): boolean {
  const paneCreated = rows.get(rootPid)?.creationTimeMs
  let row = process
  for (let depth = 0; paneCreated && depth <= MAX_SHELL_DEPTH; depth++) {
    if (row.pid === rootPid || !row.creationTimeMs) {
      return false
    }
    if (row.creationTimeMs < paneCreated) {
      return true
    }
    const parent = rows.get(row.ppid)
    if (!parent || (parent.creationTimeMs && parent.creationTimeMs > row.creationTimeMs)) {
      return false
    }
    row = parent
  }
  return false
}

function isOtherAgent(
  rows: ReadonlyMap<number, WindowsProcessIdentityRow>,
  sender: WindowsProcessIdentityRow,
  row: WindowsProcessIdentityRow
): boolean {
  return recognizeAgentProcess(row.name) !== null && !runsUnder(rows, row, sender.pid)
}

/** A shell can start a headless agent in the background while the pane's own agent holds the
 *  console, and Windows cannot say which of the two is in front. */
function sharesConsoleWithAnotherAgent(
  rows: ReadonlyMap<number, WindowsProcessIdentityRow>,
  sender: WindowsProcessIdentityRow,
  attached: ReadonlySet<number>
): boolean {
  return [...attached].some((pid) => {
    const row = rows.get(pid)
    return row !== undefined && isOtherAgent(rows, sender, row)
  })
}

/** Only the pane's own process, or one its shells started on its console, may acquire a Windows
 *  owner slot. */
export function createWindowsHookRootEvidenceReader(
  resolveRoot: HookPaneProcessIo['resolveRoot']
): HookRootEvidenceReader {
  const consoles = new WindowsPaneConsoleMemory()
  return async (request) => {
    const unproved = { verdict: 'unattached' as const }
    const unavailable = { ...unproved, unavailable: true as const }
    if (request.process.platform !== 'win32' || request.signal?.aborted) {
      return unavailable
    }
    const root = await resolveRoot(request.paneKey, request.worktreeId)
    if (!root || root === 'legacy') {
      return unavailable
    }
    let rows = indexRows(await readWindowsProcessIdentityTable().catch(() => []))
    if (String(rows.get(request.process.pid)?.creationTimeMs) !== request.process.startTime) {
      rows = indexRows(await readWindowsProcessIdentityTableFresh().catch(() => []))
    }
    if (rows.size === 0 || request.signal?.aborted) {
      return unavailable
    }
    const sender = rows.get(request.process.pid)
    const created = sender?.creationTimeMs
    if (!sender || (created && String(created) !== request.process.startTime)) {
      return unproved
    }
    const membership = membershipInPane(rows, sender, root.pid)
    if (membership === 'outside') {
      return unproved
    }
    const launchedByRoot = sender.pid === root.pid || sender.ppid === root.pid
    const withoutProof = (attached: ReadonlySet<number>) => {
      if (
        !attached.has(sender.pid) ||
        (!launchedByRoot && sharesConsoleWithAnotherAgent(rows, sender, attached))
      ) {
        return unproved
      }
      return membership === 'unknown' ? unavailable : undefined
    }
    const remembered = consoles.recall(
      request.paneKey,
      root.incarnation,
      rows,
      sender,
      (row) => isOtherAgent(rows, sender, row) && !startedOutsidePane(rows, row, root.pid)
    )
    // Each read forks a helper from the main process. Only a proof needs a new one.
    const repeated = remembered && withoutProof(remembered)
    if (repeated) {
      return repeated
    }
    const release = await consoleReads.acquire(0, request.signal)
    let attached: ReadonlySet<number> | null
    let startedAtMs: number
    try {
      if (request.signal?.aborted) {
        return unavailable
      }
      startedAtMs = Date.now()
      attached = await readWindowsConsoleAttachedProcessIds(root.pid)
    } finally {
      release()
    }
    if (!attached || request.signal?.aborted) {
      return unavailable
    }
    consoles.remember(request.paneKey, root.incarnation, { startedAtMs, rows, sender, attached })
    const answer = withoutProof(attached)
    if (answer) {
      return answer
    }
    const current = await resolveRoot(request.paneKey, request.worktreeId)
    if (!current || current === 'legacy' || current.incarnation !== root.incarnation) {
      return unproved
    }
    return { verdict: 'root', binding: root.incarnation }
  }
}
