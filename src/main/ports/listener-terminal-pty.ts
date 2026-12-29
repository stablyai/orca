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
  requireWorktreeId?: boolean
}): RegisteredPty | undefined {
  let row: AncestorProcessRow | undefined = args.rowsByPid.get(args.startPid)
  let childCreatedAtMs = Infinity
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && row; depth++) {
    const createdAtMs = row.creationTimeMs
    if (createdAtMs === undefined || createdAtMs > childCreatedAtMs) {
      return undefined
    }
    const terminal = args.terminalsByPid.get(row.pid)
    if (
      terminal &&
      createdAtMs <= terminal.registeredAtMs &&
      (!args.requireWorktreeId || terminal.worktreeId)
    ) {
      return terminal
    }
    childCreatedAtMs = createdAtMs
    row = args.rowsByPid.get(row.ppid)
  }
  return undefined
}
