import type { DescendantSnapshot } from './pty-descendant-termination'
import type { ProcessTableRow } from './pty-process-table-parser'
import { DESCENDANT_SNAPSHOT_TIMEOUT_MS } from './pty-descendant-fresh-table'
import { readTerminalPs } from './terminal-process-rows'

/** The shell under a login(1) root is its only child; several children leave the shell ambiguous. */
export function findLoginShellRow(snapshot: DescendantSnapshot): ProcessTableRow | undefined {
  const children = snapshot.descendants.filter((row) => row.ppid === snapshot.root?.pid)
  return children.length === 1 ? children[0] : undefined
}

/** Let SIGHUP decide shell-owned background jobs on graceful close; still sweep agent-created groups. */
export function excludeShellBackgroundJobs(
  snapshot: DescendantSnapshot,
  shellIsRootChild: boolean
): DescendantSnapshot {
  let shell = { pid: snapshot.root?.pid, pgid: snapshot.rootPgid }
  if (shellIsRootChild) {
    const loginShell = findLoginShellRow(snapshot)
    // Without one unambiguous shell, sweep everything rather than guess.
    if (!loginShell) {
      return snapshot
    }
    shell = loginShell
  }
  const shellJobPgids = new Set(
    snapshot.descendants
      .filter(
        (row) =>
          row.pid === row.pgid &&
          row.ppid === shell.pid &&
          row.pgid !== shell.pgid &&
          row.pgid !== snapshot.rootPgid &&
          (row.tpgid ?? 0) > 0 &&
          row.pgid !== row.tpgid
      )
      .map((row) => row.pgid)
  )
  if (shellJobPgids.size === 0) {
    return snapshot
  }
  return {
    ...snapshot,
    descendants: snapshot.descendants.filter((row) => !shellJobPgids.has(row.pgid))
  }
}

/** ps does not quote argv0, and Codex homes can contain spaces; a space before - or / means another program runs codex. */
const CODEX_MANAGED_DAEMON_COMMAND =
  /^(?:\/(?:(?! [-/]).)*\/)?codex app-server (?:daemon pid-update-loop|(?:-.* )?--managed-daemon)(?: |$)/

export function isCodexManagedDaemonCommand(command: string): boolean {
  return CODEX_MANAGED_DAEMON_COMMAND.test(command)
}

/** Codex's managed daemon and its updater serve every terminal, so the one that started them must not end them. */
export async function excludeCodexManagedDaemons(
  snapshot: DescendantSnapshot
): Promise<DescendantSnapshot> {
  // Codex starts both with setsid, so terminal jobs need no command read.
  const candidates = snapshot.descendants.filter(
    (row) => row.pid === row.pgid && (row.tpgid ?? 0) <= 0
  )
  if (candidates.length === 0) {
    return snapshot
  }
  const commands = await readTerminalPs(
    ['-ww', '-o', 'pid=,command=', '-p', candidates.map((row) => row.pid).join(',')],
    DESCENDANT_SNAPSHOT_TIMEOUT_MS
  )
  const spared = new Set<number>()
  for (const line of commands?.split('\n') ?? []) {
    const [, pid, command] = line.match(/^\s*(\d+)\s+(.*?)\s*$/) ?? []
    if (command && isCodexManagedDaemonCommand(command)) {
      spared.add(Number(pid))
    }
  }
  if (spared.size === 0) {
    return snapshot
  }
  // Snapshot rows list parents before children.
  for (const row of snapshot.descendants) {
    if (spared.has(row.ppid)) {
      spared.add(row.pid)
    }
  }
  return { ...snapshot, descendants: snapshot.descendants.filter((row) => !spared.has(row.pid)) }
}
