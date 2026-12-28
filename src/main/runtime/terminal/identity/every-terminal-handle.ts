import type { PtyRegistry } from '../lifecycle/pty-registry-contract'
import type { TerminalRecords } from '../records/terminal-records-contract'

type HandleIssuers = Pick<
  TerminalRecords,
  'getExistingTerminalHandlesForPtyId' | 'getLeavesForPty' | 'issueHandle' | 'issuePtyHandle'
>

export function everyHandleOf(
  ptyId: string,
  records: HandleIssuers,
  registry: Pick<PtyRegistry, 'ensurePtyRecord'>
): string[] {
  const handles = new Set(records.getExistingTerminalHandlesForPtyId(ptyId))
  for (const leaf of records.getLeavesForPty(ptyId).filter((candidate) => candidate.connected)) {
    handles.add(records.issueHandle(leaf))
  }
  const pty = registry.ensurePtyRecord(ptyId)
  if (!pty) {
    throw Object.assign(new Error('terminal_worktree_sleep_handle_unavailable'), { ptyId })
  }
  if (handles.size === 0) {
    handles.add(records.issuePtyHandle(pty))
  }
  return [...handles].sort()
}
