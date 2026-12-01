import { assertPrivateHistoryForLocalPtyRestore } from '../../../ipc/pty/host-env/spawn-startup-runtime'
import { resolveWorktreeMetaOwner } from '../../../persistence/host-qualified-worktree-meta'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { parseExactWorktreeIdSelector } from '../../workspaces/catalog/runtime-worktree-selection'
import type { TerminalWorkspaceLaunchOptions } from './terminal-workspace-launch-target'

/** A saved Git workspace names its path before the catalog runs Git to find its live row. */
export function checkSavedWorktreePrivateHistory(
  store: RuntimeStore | null,
  selector: string,
  options: TerminalWorkspaceLaunchOptions
): Promise<void> | undefined {
  if (
    process.platform !== 'win32' ||
    !options.passiveCodexRestore ||
    options.wslUserAct ||
    !store
  ) {
    return
  }
  const settings = store.getSettings()
  if (settings.codexShareHistoryAcrossAccounts !== false) {
    return
  }
  const saved = parseExactWorktreeIdSelector(selector)
  if (!saved || resolveWorktreeMetaOwner(store, saved.id)?.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return
  }
  return assertPrivateHistoryForLocalPtyRestore(
    {
      worktreeId: saved.id,
      cwd: saved.path,
      sessionId: undefined,
      shellOverride: undefined,
      projectRuntimeSource: { kind: 'store', store, tabId: options.restoreTabId },
      preAdopted: false,
      resolveStartupCwd: (_id, cwd) => cwd
    },
    settings
  )
}
