import { join } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { paneHistorySessionId } from '../../../persistence/migrating-orcad-catalog/terminal-history/orcad-terminal-history-installer'
import { snapshotReadPaths } from '../../../pty/scrollback/terminal-scrollback-snapshots'
import { holderOfTabList } from '../../session-tabs/person/person-workspace-target'
import { hasParkedTabHistory, installParkedPaneHistory } from './parked-pane-history-installer'

type LaunchScope = { connectionId: string | null; path?: string }

type ClaimHost = {
  resolveTerminalWorkspaceLaunchScope: (
    selector: string,
    createdWorktree?: undefined,
    options?: { wslUserAct?: boolean }
  ) => Promise<LaunchScope>
  getWorkspaceSessionForWorktree: (worktreeId: string) => WorkspaceSessionState | null
}

type ClaimStore = { getTerminalScrollbackSnapshotReadPaths?: (ref: string) => string[] } | null

/**
 * Installs any parked scrollback for `tab.parentTabId` and returns the pane-derived session id
 * when this host's daemon history holds an interrupted session for it; undefined otherwise.
 */
export async function claimMovedPaneHistorySession(
  host: ClaimHost,
  worktreeId: string,
  tab: { parentTabId: string; leafId: string; startupCwd?: string },
  wslUserAct = false,
  store?: ClaimStore,
  historyRoot?: string
): Promise<string | undefined> {
  const scopeSelector = `id:${holderOfTabList(worktreeId).home}`
  const dir = historyRoot ?? join(getAppEnvironment().getPath('userData'), 'terminal-history')
  const session = host.getWorkspaceSessionForWorktree(worktreeId)
  let resolvedWorkspace: LaunchScope | undefined
  if (hasParkedTabHistory(session, tab.parentTabId)) {
    resolvedWorkspace = await host.resolveTerminalWorkspaceLaunchScope(scopeSelector, undefined, {
      wslUserAct
    })
    if (resolvedWorkspace.connectionId === null) {
      // Non-ENOENT install errors propagate so the pane fails start with its parked record intact.
      await installParkedPaneHistory({
        historyRoot: dir,
        worktreeId,
        tabId: tab.parentTabId,
        session: session!,
        cwd: tab.startupCwd || resolvedWorkspace.path || '',
        readRefPaths: (ref) =>
          store?.getTerminalScrollbackSnapshotReadPaths?.(ref) ?? snapshotReadPaths(ref)
      })
    }
  }
  try {
    const sessionId = paneHistorySessionId(worktreeId, makePaneKey(tab.parentTabId, tab.leafId))
    const probe = await new HistoryReader(dir).probeRestorableHistoryAsync(sessionId)
    if (probe.status !== 'restorable') {
      return undefined
    }
    const workspace =
      resolvedWorkspace ??
      (await host.resolveTerminalWorkspaceLaunchScope(scopeSelector, undefined, { wslUserAct }))
    // Why never over SSH: only this host's own daemon holds the installed history.
    return workspace.connectionId === null ? sessionId : undefined
  } catch {
    // Why: history is best effort; the pane still starts, only without what it showed before.
    return undefined
  }
}
