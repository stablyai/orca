import { assertPrivateHistoryForLocalPtyRestore } from '../../../ipc/pty/host-env/spawn-startup-runtime'
import { assertPrivateWslCodexHistoryForRestore } from '../../../codex/history/shared-store/wsl-private-codex-history'
import { resolveWorktreeMetaOwner } from '../../../persistence/host-qualified-worktree-meta'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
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
  if (!saved) {
    return
  }
  const repos = createRepoRowExecutionHostLookup(store.getRepos())
  const owner = resolveWorktreeMetaOwner(store, saved.id, repos)
  if (owner?.hostId !== LOCAL_EXECUTION_HOST_ID) {
    const distro = wslDistroForPath(saved.path)
    if (
      !owner &&
      distro &&
      repos
        .rowsFor(saved.repoId)
        .some((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
    ) {
      // Catalog resolution could open this share before it can distinguish the local and remote rows.
      return assertPrivateWslCodexHistoryForRestore(settings, { runtime: 'wsl', wslDistro: distro })
    }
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
