// Whose a terminal is, decided once. The owner's side (window, sidebar, Resource Manager, devices,
// plugins, stats, process lists) reads the owner's terminals alone through `isOwnerPty`/`ptysVisibleTo`;
// a teammate's own (filed under their person key) and an unknown one reach none of it.
import {
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey,
  type PersonWorkspaceRef
} from '../../../../shared/workspace/identity/person-workspace-key'
import { structuredAgentSessionIdOfTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { parsePtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import { teammateOfPty } from './runtime-terminal-state-records'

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

/** The teammate whose own terminal this is, from its record or else its minted id alone. */
export function teammateOfPtyId(ptyId: string, pty?: FiledPty): PersonWorkspaceRef | null {
  const filed = ptyWorkspaceOf(ptyId, pty)
  return filed ? parsePersonWorkspaceKey(filed) : null
}

/** Whether a fact filed under a workspace (an agent status row, which hook ingress files and drops
 *  when unplaceable; a workspace's activity) is the owner's: not filed under a teammate's own. */
export function isOwnerFiled(worktreeId: string | null | undefined): boolean {
  return !isPersonWorkspaceKey(worktreeId)
}

/** Whether an agent pane belongs to the owner's host lists (sidebar, alerts, badge): a chat pane,
 *  or a terminal filed under an owner workspace. Unplaced panes (no workspace) are excluded. */
export function isHostListAgentPane(
  paneKey: string,
  worktreeId: string | null | undefined
): boolean {
  return (
    structuredAgentSessionIdOfTab(parsePaneKey(paneKey)?.tabId ?? '') !== null ||
    (!!worktreeId && isOwnerFiled(worktreeId))
  )
}

/** The terminals `viewer` sees of the runtime's records: the owner's, and for a teammate their own
 *  too. The one whole read an owner-facing reader makes. */
export function ptysVisibleTo<T extends { readonly ptyId: string; readonly worktreeId: string }>(
  viewer: TabPerson,
  ptys: ReadonlyMap<string, T>
): Map<string, T> {
  return new Map(
    [...ptys].filter(
      ([ptyId, pty]) =>
        isOwnerPty(ptyId, pty) || (viewer !== 'owner' && teammateOfPty(pty) === viewer)
    )
  )
}
