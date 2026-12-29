// The one rule for which agent statuses the owner's window hears, pushed or pulled: a teammate's own
// terminal in a shared agent's Home is filed under their own workspace and reports to their own
// devices, never to the owner's window or the paired clients it relays to. Every other status is the
// owner's.
import { getPtyIdForPaneKey } from '../../pty/pane/key-state'
import { windowHearsPty } from '../../runtime/client/events/window-relay-guard'
import { windowOwns } from '../../runtime/session-tabs/person/person-workspace-target'
import { isTeammatePty } from '../../runtime/terminal/records/pty-audience'
import type { TerminalRecordsPart } from '../../runtime/terminal/records/terminal-records-part'

export type OwnerWindowAgentStatusRuntime = {
  parts: { records: Pick<TerminalRecordsPart, 'ptyOfStatusPane'> }
}

/** A status names its workspace (a row is filed under its terminal's as it arrives), its terminal,
 *  or its pane: the terminal bound to it now, or kept after it ended. Any of them a teammate's keeps
 *  it from the window, by the guard's own rule for terminals (`windowHearsPty`). */
export function ownerWindowShowsAgentPane(
  runtime: OwnerWindowAgentStatusRuntime | null | undefined,
  identity: { paneKey?: string; ptyId?: string; worktreeId?: string }
): boolean {
  if (identity.worktreeId && !windowOwns(identity.worktreeId)) {
    return false
  }
  const { paneKey } = identity
  const pty = paneKey ? runtime?.parts.records.ptyOfStatusPane(paneKey) : null
  // The pane's terminal is judged by its own record too, guard set or not.
  if (pty && isTeammatePty(pty.ptyId, pty)) {
    return false
  }
  const ptyIds = [identity.ptyId, paneKey ? getPtyIdForPaneKey(paneKey) : null, pty?.ptyId]
  return ptyIds.every((ptyId) => !ptyId || windowHearsPty(ptyId))
}

/** Whether the owner's window hears a terminal's migration notice, or its clear. */
export function ownerWindowHearsMigrationNotice(
  runtime: OwnerWindowAgentStatusRuntime | null | undefined,
  entry: { ptyId: string; worktreeId?: string; tabId?: string; leafId?: string; paneKey?: string }
): boolean {
  const paneKey =
    entry.paneKey ?? (entry.tabId && entry.leafId ? `${entry.tabId}:${entry.leafId}` : undefined)
  return ownerWindowShowsAgentPane(runtime, {
    ptyId: entry.ptyId,
    ...(entry.worktreeId ? { worktreeId: entry.worktreeId } : {}),
    ...(paneKey ? { paneKey } : {})
  })
}
