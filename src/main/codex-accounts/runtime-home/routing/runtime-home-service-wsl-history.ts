import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveWslCodexSessionSourceHome } from '../../../codex/history/rollouts/codex-session-source-home'
import { LazyWslCodexAccountHistoryLaunches } from '../../../codex/history/shared-store/lazy-wsl-codex-account-history'
import { getDefaultWslDistro } from '../../../wsl/discovery/distro-catalog'
import { CodexRuntimeHomeSync } from '../runtime-home-service-sync'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'

export abstract class CodexRuntimeHomeWslHistory extends CodexRuntimeHomeSync {
  private readonly wslAccountHistory = new LazyWslCodexAccountHistoryLaunches()

  protected reconcileWslHistoryImportSettings(): void {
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
    const distro =
      target.wslDistro?.trim() || parseWslUncPath(runtimeHomePath)?.distro || getDefaultWslDistro()
    const storeHome = distro
      ? this.getWslSystemCodexHomePath({ runtime: 'wsl', wslDistro: distro })
      : null
    if (!distro || !storeHome) {
      return Promise.resolve()
    }
    const linuxPathOf = (home: string): string => parseWslUncPath(home)?.linuxPath ?? home
    const launched = linuxPathOf(runtimeHomePath)
    const historyStore = { distro, storeHome: linuxPathOf(storeHome) }
    const settings = this.store.getSettings()
    const shared = isCodexHistorySharedAcrossAccounts(settings)
    const run = (accountHome: string, forLaunch: boolean): Promise<void> =>
      this.wslAccountHistory.run(
        {
          ...historyStore,
          accountHome,
          shared
        },
        { forLaunch }
      )
    const accountHomes = this.store
      .getSettings()
      .codexManagedAccounts.flatMap(
        (account) => this.getWslLaunchCodexHomePath(account, distro) ?? []
      )
      .map(linuxPathOf)
    // The launched home first: the launch waits for it, never for its siblings' migrations.
    const launch = accountHomes.includes(launched) ? run(launched, true) : Promise.resolve()
    for (const home of accountHomes.filter((candidate) => candidate !== launched)) {
      void run(home, false).catch((error: unknown) => {
        console.warn('[codex-account-history] WSL background history pass failed:', error)
      })
    }
    const source = resolveWslCodexHistorySource(settings, distro)
    if (shared && source) {
      this.wslAccountHistory.importSource({
        ...historyStore,
        sourceHome: source
      })
    } else if (accountHomes.length === 0) {
      this.wslAccountHistory.visitStore(historyStore)
    }
    return launch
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
