import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { CodexAccountHistoryPasses } from '../../../codex/history/shared-store/codex-account-history-passes'
import type { Store } from '../../../persistence/loading-store/store'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'
import type { HostAccountSelection } from './host-account-selection'

/** Links host account homes' conversations into ~/.codex as the sharing setting asks. */
export class HostAccountHistory {
  constructor(
    private readonly store: Pick<Store, 'getSettings'>,
    private readonly selection: Pick<HostAccountSelection, 'getTrustedHostHomes'>,
    private readonly passes: Pick<CodexAccountHistoryPasses, 'run' | 'runAll' | 'importHistory'>
  ) {}

  /** Links this home's history into ~/.codex (fresh private folders when sharing is off). */
  prepare(accountHome: string, options: { forLaunch?: boolean } = {}): Promise<void> {
    return this.passes.run(
      accountHome,
      isCodexHistorySharedAcrossAccounts(this.store.getSettings()),
      options
    )
  }

  /** Copies conversations from the import folder setting into ~/.codex; only while sharing is on. */
  importInBackground(options: { settingChanged?: boolean } = {}): void {
    void this.passes.importHistory(() => this.store.getSettings(), options)
  }

  /** Brings every trusted host account's history into the store without waiting for its launch. */
  prepareAllInBackground(): void {
    this.passes.runAll(
      this.selection.getTrustedHostHomes(),
      isCodexHistorySharedAcrossAccounts(this.store.getSettings())
    )
  }

  /**
   * For launches pinned to a home other than the selected account's, such as a resume. Only
   * shares: provenance chose this home for a transcript that unsharing would move out of reach.
   */
  async prepareForPinnedHome(home: string): Promise<void> {
    if (!isCodexHistorySharedAcrossAccounts(this.store.getSettings())) {
      return
    }
    const key = normalizeRuntimePathForComparison(home)
    const accountHome = this.selection
      .getTrustedHostHomes()
      .find((candidate) => normalizeRuntimePathForComparison(candidate) === key)
    if (accountHome) {
      await this.prepare(accountHome, { forLaunch: true })
    }
  }
}
