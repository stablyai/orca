import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { LazyWslCodexAccountHistoryLaunches } from '../../../codex/history/shared-store/lazy-wsl-codex-account-history'
import type { Store } from '../../../persistence/loading-store/store'
import { getDefaultWslDistro } from '../../../wsl/discovery/distro-catalog'
import { isCodexHistorySharedAcrossAccounts } from '../routing/codex-history-sharing'
import { getWslAccountCodexHomePath, getWslSystemCodexHomePath } from './wsl-codex-home-paths'

/** Links a distro's account homes into its own ~/.codex; host and guest stores stay separate. */
export class WslAccountHistory {
  private readonly launches = new LazyWslCodexAccountHistoryLaunches()

  constructor(private readonly store: Pick<Store, 'getSettings'>) {}

  /** The launched WSL account home's pass is awaited, ahead of the distro's other homes. */
  prepare(target: CodexAccountSelectionTarget, runtimeHomePath: string | null): Promise<void> {
    if (process.platform !== 'win32' || !runtimeHomePath) {
      return Promise.resolve()
    }
    const distro =
      target.wslDistro?.trim() || parseWslUncPath(runtimeHomePath)?.distro || getDefaultWslDistro()
    const storeHome = distro
      ? getWslSystemCodexHomePath({ runtime: 'wsl', wslDistro: distro })
      : null
    if (!distro || !storeHome) {
      return Promise.resolve()
    }
    const linuxPathOf = (home: string): string => parseWslUncPath(home)?.linuxPath ?? home
    const launched = linuxPathOf(runtimeHomePath)
    const run = (accountHome: string, forLaunch: boolean): Promise<void> =>
      this.launches.run(
        {
          distro,
          accountHome,
          storeHome: linuxPathOf(storeHome),
          shared: isCodexHistorySharedAcrossAccounts(this.store.getSettings())
        },
        { forLaunch }
      )
    const accountHomes = this.store
      .getSettings()
      .codexManagedAccounts.flatMap((account) => getWslAccountCodexHomePath(account, distro) ?? [])
      .map(linuxPathOf)
    // The launched home first: the launch waits for it, never for its siblings' migrations.
    const launch = accountHomes.includes(launched) ? run(launched, true) : Promise.resolve()
    for (const home of accountHomes.filter((candidate) => candidate !== launched)) {
      void run(home, false)
    }
    return launch
  }
}
