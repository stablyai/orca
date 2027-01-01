import type { WindowsProcessIdentityRow } from '../../windows/windows-process-table'

type Rows = ReadonlyMap<number, WindowsProcessIdentityRow>

type PaneConsoleRead = {
  incarnation: string
  startedAtMs: number
  /** A process created before this that the read did not list is not on the console. */
  settledBeforeMs: number
  /** `createdMs` is undefined for a process the table did not list yet. */
  processes: Map<number, { createdMs: number | undefined; attached: boolean }>
}

// One read per pane; an evicted one only costs a re-read.
const MAX_PANES = 256
// A new process is in the process table before it connects to its console.
const CONSOLE_CONNECT_MS = 5_000

function wasAttached(read: PaneConsoleRead, row: WindowsProcessIdentityRow): boolean | undefined {
  const created = row.creationTimeMs
  if (created === undefined) {
    return undefined
  }
  const known = read.processes.get(row.pid)
  if (known) {
    return known.createdMs === created ? known.attached : undefined
  }
  return created < read.settledBeforeMs ? false : undefined
}

/** The last console read of each pane. A process joins its console as it starts and leaves by
 *  exiting, so a read stays good until a process it could not have seen matters. */
export class WindowsPaneConsoleMemory {
  private readonly reads = new Map<string, PaneConsoleRead>()

  remember(
    paneKey: string,
    incarnation: string,
    read: {
      startedAtMs: number
      rows: Rows
      sender: WindowsProcessIdentityRow
      attached: ReadonlySet<number>
    }
  ): void {
    const processes: PaneConsoleRead['processes'] = new Map()
    for (const pid of read.attached) {
      processes.set(pid, { createdMs: read.rows.get(pid)?.creationTimeMs, attached: true })
    }
    // A sender has already run far enough to post a hook, so this read settles it.
    processes.set(read.sender.pid, {
      createdMs: read.sender.creationTimeMs,
      attached: read.attached.has(read.sender.pid)
    })
    this.reads.delete(paneKey)
    this.reads.set(paneKey, {
      incarnation,
      startedAtMs: read.startedAtMs,
      settledBeforeMs: read.startedAtMs - CONSOLE_CONNECT_MS,
      processes
    })
    if (this.reads.size > MAX_PANES) {
      this.reads.delete(this.reads.keys().next().value!)
    }
  }

  /** Which running processes the last read saw on the pane's console. Undefined when it cannot
   *  place the sender or a process that `matters`; one off the console needs no other answer. */
  recall(
    paneKey: string,
    incarnation: string,
    rows: Rows,
    sender: WindowsProcessIdentityRow,
    matters: (row: WindowsProcessIdentityRow) => boolean
  ): ReadonlySet<number> | undefined {
    const read = this.reads.get(paneKey)
    // A clock set back makes a new process look older than the read.
    if (!read || read.incarnation !== incarnation || Date.now() < read.startedAtMs) {
      return undefined
    }
    const senderAttached = wasAttached(read, sender)
    if (!senderAttached) {
      return senderAttached === false ? new Set() : undefined
    }
    const attached = new Set<number>()
    for (const row of rows.values()) {
      const known = wasAttached(read, row)
      if (known) {
        attached.add(row.pid)
      } else if (known === undefined && matters(row)) {
        return undefined
      }
    }
    return attached
  }
}
