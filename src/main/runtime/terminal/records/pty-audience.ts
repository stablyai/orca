// Whose a terminal is, decided once. The owner's side (window, sidebar, Resource Manager, devices,
// plugins, stats, process lists) reads the owner's terminals alone through `isOwnerPty`/`ownerPtys`;
// a teammate's own (filed under their person key) and an unknown one reach none of it.
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { parsePtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'

type FiledPty = { readonly worktreeId?: string | null } | null | undefined

/** The workspace a terminal is filed under: its record's, else the one its session id was minted
 *  in; null when neither names one (an unminted id with no record yet). */
export function ptyWorkspaceOf(ptyId: string, pty?: FiledPty): string | null {
  return pty?.worktreeId || parsePtySessionId(ptyId).worktreeId
}

/** Whether a terminal is the owner's: filed under a workspace that is not a teammate's own.
 *  Unknown is not the owner's. */
export function isOwnerPty(ptyId: string, pty?: FiledPty): boolean {
  const filed = ptyWorkspaceOf(ptyId, pty)
  return filed !== null && !isPersonWorkspaceKey(filed)
}

/** Whether a terminal is known to be a teammate's own: what an inventory of every process (the
 *  daemon's listing, the Resource Manager) leaves out for the owner. */
export function isTeammatePty(ptyId: string, pty?: FiledPty): boolean {
  return isPersonWorkspaceKey(ptyWorkspaceOf(ptyId, pty))
}

/** Whether a fact filed under a workspace (an agent status row, which hook ingress files and drops
 *  when unplaceable; a workspace's activity) is the owner's: not filed under a teammate's own. */
export function isOwnerFiled(worktreeId: string | null | undefined): boolean {
  return !isPersonWorkspaceKey(worktreeId)
}

/** The owner's terminals of a set of records. */
export function ownerPtys<T extends { readonly ptyId: string; readonly worktreeId: string }>(
  ptys: Iterable<T>
): T[] {
  return [...ptys].filter((pty) => isOwnerPty(pty.ptyId, pty))
}
