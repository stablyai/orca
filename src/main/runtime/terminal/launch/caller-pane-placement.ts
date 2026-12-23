import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { findTerminalTabIdForLeaf } from '../../../persistence/terminal-topology/pane-ownership/terminal-topology-membership'
import type { TerminalCreateOptions } from './terminal-create-options'
import { randomUUID } from 'node:crypto'
import { mintTablessPtySession } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { heldTerminalCreate } from '../../session-tabs/person/teammate-workspace-surfaces'

/** `opts` targeting the group of the tab showing the caller's pane, where the new tab goes last. */
function inCallerTabGroup<O extends Pick<TerminalCreateOptions, 'callerPaneKey'>>(
  session: WorkspaceSessionState | null,
  worktreeId: string,
  opts: O
): O {
  const leafId = opts.callerPaneKey ? parsePaneKey(opts.callerPaneKey)?.leafId : undefined
  const tabId = session && leafId ? findTerminalTabIdForLeaf(session, leafId) : undefined
  const groupId = tabId
    ? session?.tabGroups?.[worktreeId]?.find((group) => group.tabOrder.includes(tabId))?.id
    : undefined
  return groupId ? { ...opts, targetGroupId: groupId } : opts
}

/** `opts` for a create filed under `list`: a tab in that list, or a tabless terminal, whose id names
 *  the pane key it starts under and which no client gets a row for. */
export function placedTerminalCreate(
  session: WorkspaceSessionState | null,
  list: string,
  opts: TerminalCreateOptions
): TerminalCreateOptions {
  return opts.tabless
    ? {
        ...opts,
        ...mintTablessPtySession(list, randomUUID()),
        isNewSession: true,
        deferMobileSessionPublish: true
      }
    : inCallerTabGroup(session, list, heldTerminalCreate({ id: list }, opts))
}
