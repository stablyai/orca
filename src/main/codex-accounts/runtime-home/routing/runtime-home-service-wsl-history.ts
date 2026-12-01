import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveWslCodexSessionSourceHome } from '../../../codex/history/rollouts/codex-session-source-home'
import { LazyWslCodexAccountHistoryLaunches } from '../../../codex/history/shared-store/lazy-wsl-codex-account-history'
import { assertPrivateWslCodexHistoryForRestore } from '../../../codex/history/shared-store/wsl-private-codex-history'
import { wslUserActSettlement } from '../../../wsl/discovery/wsl-user-act-scope'
import { CodexRuntimeHomeSync } from '../runtime-home-service-sync'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'

export abstract class CodexRuntimeHomeWslHistory extends CodexRuntimeHomeSync {
  private readonly wslAccountHistory = new LazyWslCodexAccountHistoryLaunches()

  reconcileWslHistoryImportSettings(): void {
    const settings = this.store.getSettings()
    this.wslAccountHistory.cancelImports(
      ({ distro, sourceHome }) =>
        isCodexHistorySharedAcrossAccounts(settings) &&
        resolveWslCodexHistorySource(settings, distro) === sourceHome
    )
  }

  stopWslCodexHistoryWork(): void {
    this.wslAccountHistory.cancelImports()
  }

  // Inside the distro its ~/.codex is the store; host and guest stores stay separate.
  /** The launched WSL account home's pass is awaited, ahead of the distro's other homes. */
  protected prepareWslAccountHistory(
    target: CodexAccountSelectionTarget,
    runtimeHomePath: string | null
  ): Promise<void> {
    if (process.platform !== 'win32' || !runtimeHomePath) {
      return Promise.resolve()
    }
    const distro = target.wslDistro?.trim() || parseWslUncPath(runtimeHomePath)?.distro
    const storeHome = distro
      ? this.getWslSystemCodexHomePath({ runtime: 'wsl', wslDistro: distro }, { probeHome: false })
      : null
    const settings = this.store.getSettings()
    if (!distro || !storeHome) {
      return assertPrivateWslCodexHistoryForRestore(settings, target) ?? Promise.resolve()
    }
    const linuxPathOf = (home: string): string => parseWslUncPath(home)?.linuxPath ?? home
    const accountHomes = settings.codexManagedAccounts
      .flatMap((account) => this.getWslLaunchCodexHomePath(account, distro) ?? [])
      .map(linuxPathOf)
    return this.wslAccountHistory.prepareLaunch(
      {
        distro,
        storeHome: linuxPathOf(storeHome),
        launchedHome: linuxPathOf(runtimeHomePath),
        accountHomes,
        shared: isCodexHistorySharedAcrossAccounts(settings),
        sourceHome: resolveWslCodexHistorySource(settings, distro)
      },
      wslUserActSettlement(distro)
    )
  }
}

/** A WSL history source is either this distro's Linux path or its matching UNC spelling. */
function resolveWslCodexHistorySource(
  settings: Parameters<typeof resolveWslCodexSessionSourceHome>[0],
  distro: string
): string | null {
  const source = resolveWslCodexSessionSourceHome(settings, distro)
  const unc = source ? parseWslUncPath(source) : null
  if (unc) {
    return unc.distro.toLowerCase() === distro.toLowerCase() ? unc.linuxPath : null
  }
  return source?.startsWith('/') ? source : null
}
