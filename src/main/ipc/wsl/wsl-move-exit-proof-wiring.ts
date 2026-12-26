/** The exit proof's production sources: the daemon, in-process terminals, saved history and tabs. */
import { join } from 'node:path'
import { decodeSavedLocalPtyId } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { readTerminalHistoryCheckpoint } from '../../daemon/history/restoration/terminal-history-checkpoint-reader'
import { getHistorySessionDirName } from '../../daemon/history/storage/history-paths'
import { readTerminalHistoryMetaAsync } from '../../daemon/history/storage/terminal-history-metadata'
import { getDaemonHistoryDirPath } from '../../daemon/launch/daemon-launch-paths'
import {
  ensureDaemonPtyProviderInitialized,
  getDaemonProvider,
  isDeferredDaemonInitPending,
  listInProcessFallbackTerminals,
  listLiveDaemonSessions
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { findUnlistedLiveDaemon } from '../../daemon/providers/lifecycle/unlisted-live-daemon'
import type { Store } from '../../persistence/loading-store/store'
import {
  proveWslMoveTerminalsExited,
  type WslMoveExitProof,
  type WslMoveExitProofScope,
  type WslMoveSavedFolders
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-exit-proof'
import { wslMoveTabTitle } from '../../persistence/moving-wsl-projects/terminal-state/wsl-move-slept-scrollback'

export async function proveWslMoveExitedInApp(
  store: Pick<Store, 'getFolderWorkspaces'>,
  scope: WslMoveExitProofScope,
  terminalName: (sessionId: string) => string | null,
  isScopeFenced: () => boolean
): Promise<WslMoveExitProof> {
  if (!getDaemonProvider() && isDeferredDaemonInitPending()) {
    await ensureDaemonPtyProviderInitialized()
  }
  return proveWslMoveTerminalsExited(
    {
      listSessions: listLiveDaemonSessions,
      listFallbackSessions: listInProcessFallbackTerminals,
      findUnlistedDaemon: findUnlistedLiveDaemon,
      savedFolders: (sessionId) => savedTerminalFolders(getDaemonHistoryDirPath(), sessionId),
      folderPath: (key) =>
        store.getFolderWorkspaces().find(({ id }) => folderWorkspaceKey(id) === key)?.folderPath ??
        null,
      terminalName,
      isScopeFenced
    },
    scope
  )
}

/** Both saved folders: after a restore, a shell can have started where the checkpoint says. */
async function savedTerminalFolders(
  historyDir: string,
  sessionId: string
): Promise<WslMoveSavedFolders> {
  // In this order: a checkpoint is saved before the probed folder it replaces is cleared.
  const meta = await readTerminalHistoryMetaAsync(historyDir, sessionId)
  const checkpoint = await readTerminalHistoryCheckpoint(
    join(historyDir, getHistorySessionDirName(sessionId), 'checkpoint.json')
  )
  const folders = [
    ...(meta.status === 'readable' ? [meta.meta.cwd, meta.meta.lastProbedCwd] : []),
    ...(checkpoint.status === 'readable' ? [checkpoint.checkpoint.cwd] : [])
  ]
  return {
    folders: folders.filter((folder): folder is string => Boolean(folder)),
    complete: meta.status !== 'unreadable' && checkpoint.status !== 'unreadable'
  }
}

/** The terminal's tab, and in brackets the window it is in unless that is the main one. */
export function wslMoveTerminalName(
  session: WorkspaceSessionState,
  sessionId: string,
  secondWindowTitle: (worktreeId: string, tabId: string) => string | undefined
): string | null {
  const isBound = (ptyId: string | null | undefined): boolean =>
    Boolean(ptyId) && decodeSavedLocalPtyId(ptyId ?? '') === sessionId
  const tab = Object.values(session.tabsByWorktree ?? {})
    .flat()
    .find(
      ({ id, ptyId }) =>
        isBound(ptyId) ||
        Object.values(session.terminalLayoutsByTabId?.[id]?.ptyIdsByLeafId ?? {}).some(isBound)
    )
  const title = tab ? wslMoveTabTitle(session, tab.id) : null
  const window = tab && title ? secondWindowTitle(tab.worktreeId, tab.id) : undefined
  return window ? `${title} (${window})` : title
}
