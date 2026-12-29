import type { RegisteredPty } from '../memory/pty-registry'

export type AncestorProcessRow = {
  pid: number
  ppid: number
  creationTimeMs?: number
}

const MAX_ANCESTOR_DEPTH = 64

export function terminalsByRootPid(ptys: readonly RegisteredPty[]): Map<number, RegisteredPty> {
  const map = new Map<number, RegisteredPty>()
  for (const pty of ptys) {
    if (pty.pid !== null) {
      map.set(pty.pid, pty)
    }
  }
  return map
}

export function findOwningTerminalPty(args: {
  startPid: number
  rowsByPid: ReadonlyMap<number, AncestorProcessRow>
  terminalsByPid: ReadonlyMap<number, RegisteredPty>
  requireStartTimes: boolean
  requireWorktreeId?: boolean
}): RegisteredPty | undefined {
  let row: AncestorProcessRow | undefined = args.rowsByPid.get(args.startPid)
  let childCreatedAtMs = Infinity
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && row; depth++) {
    const createdAtMs = row.creationTimeMs
    if (args.requireStartTimes && createdAtMs === undefined) {
      return undefined
    }
    if (createdAtMs !== undefined && createdAtMs > childCreatedAtMs) {
      return undefined
    }
    const terminal = args.terminalsByPid.get(row.pid)
    if (
      terminal &&
      (createdAtMs === undefined || createdAtMs <= terminal.registeredAtMs) &&
      (!args.requireWorktreeId || terminal.worktreeId)
    ) {
      return terminal
    }
    if (createdAtMs !== undefined) {
      childCreatedAtMs = createdAtMs
    }
    row = args.rowsByPid.get(row.ppid)
  }
  return undefined
}

/** Field 4 (`ppid`) of `/proc/<pid>/stat`, read past the parenthesised comm which may contain spaces or `)`. */
export function parseLinuxProcStatPpid(stat: string): number | null {
  const closingParen = stat.lastIndexOf(')')
  if (closingParen === -1) {
    return null
  }
  const ppid = Number(
    stat
      .slice(closingParen + 1)
      .trim()
      .split(/\s+/)[1]
  )
  return Number.isSafeInteger(ppid) && ppid > 0 ? ppid : null
}
