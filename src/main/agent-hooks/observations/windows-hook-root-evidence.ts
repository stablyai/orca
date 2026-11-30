import type {
  HookPaneProcessIo,
  HookRootEvidenceReader
} from '../../../shared/agent-hook-listener/presence/hook-process-root-evidence'
import {
  readWindowsProcessIdentityTable,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from '../../windows/windows-process-table'

const indexes = new WeakMap<WindowsProcessIdentityRow[], Map<number, WindowsProcessIdentityRow>>()

function indexRows(rows: WindowsProcessIdentityRow[]): Map<number, WindowsProcessIdentityRow> {
  let index = indexes.get(rows)
  if (!index) {
    index = new Map(rows.map((row) => [row.pid, row]))
    indexes.set(rows, index)
  }
  return index
}

/** Only the pane's own process or its direct child may acquire a Windows owner slot. */
export function createWindowsHookRootEvidenceReader(
  resolveRoot: HookPaneProcessIo['resolveRoot']
): HookRootEvidenceReader {
  return async (request) => {
    const unproved = { verdict: 'unattached' as const }
    if (request.process.platform !== 'win32' || request.signal?.aborted) {
      return unproved
    }
    const root = await resolveRoot(request.paneKey, request.worktreeId)
    if (!root || root === 'legacy') {
      return unproved
    }
    let rows = indexRows(await readWindowsProcessIdentityTable().catch(() => []))
    if (String(rows.get(request.process.pid)?.creationTimeMs) !== request.process.startTime) {
      rows = indexRows(await readWindowsProcessIdentityTableFresh().catch(() => []))
    }
    const sender = rows.get(request.process.pid)
    const pane = rows.get(root.pid)
    if (
      request.signal?.aborted ||
      !sender?.creationTimeMs ||
      String(sender.creationTimeMs) !== request.process.startTime ||
      !pane?.creationTimeMs ||
      sender.creationTimeMs < pane.creationTimeMs
    ) {
      return unproved
    }
    const current = await resolveRoot(request.paneKey, request.worktreeId)
    if (!current || current === 'legacy' || current.incarnation !== root.incarnation) {
      return unproved
    }
    return sender.pid === root.pid || sender.ppid === root.pid
      ? { verdict: 'root', binding: root.incarnation }
      : unproved
  }
}
