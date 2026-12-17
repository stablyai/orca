import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { findTerminalTabIdForLeaf } from '../../../persistence/terminal-topology/pane-ownership/terminal-topology-membership'
import type { TerminalCreateOptions } from './terminal-create-options'

/** `opts` targeting the group of the tab showing the caller's pane, where the new tab goes last,
 *  and that tab's folder, which the new tab joins when the caller named none. */
export function inCallerTabGroup<
  O extends Pick<TerminalCreateOptions, 'callerPaneKey' | 'tabFolder'>
>(session: WorkspaceSessionState | null, worktreeId: string, opts: O): O {
  const leafId = opts.callerPaneKey ? parsePaneKey(opts.callerPaneKey)?.leafId : undefined
  const tabId = session && leafId ? findTerminalTabIdForLeaf(session, leafId) : undefined
  const groupId = tabId
    ? session?.tabGroups?.[worktreeId]?.find((group) => group.tabOrder.includes(tabId))?.id
    : undefined
  return groupId
    ? { ...opts, targetGroupId: groupId, tabFolder: opts.tabFolder ?? { withTabId: tabId! } }
    : opts
}
