import type {
  WslCodexAccountHistoryLaunches,
  WslCodexAccountHistoryTarget,
  WslCodexHistoryImportTarget
} from './wsl-codex-account-history'
import type { WslHistoryStore } from './wsl-codex-history-guest'

/** Lazy wrapper so Windows/WSL Codex account history stays off startup on non-WSL hosts. */
export class LazyWslCodexAccountHistoryLaunches {
  private instance: Promise<WslCodexAccountHistoryLaunches> | null = null

  private load(): Promise<WslCodexAccountHistoryLaunches> {
    if (!this.instance) {
      const loading = import('./wsl-codex-account-history')
        .then(({ WslCodexAccountHistoryLaunches }) => new WslCodexAccountHistoryLaunches())
        .catch((error) => {
          if (this.instance === loading) {
            this.instance = null
          }
          throw error
        })
      this.instance = loading
    }
    return this.instance
  }

  async run(
    target: WslCodexAccountHistoryTarget,
    options?: { forLaunch?: boolean }
  ): Promise<void> {
    const launches = await this.load()
    return launches.run(target, options)
  }

  importSource(target: WslCodexHistoryImportTarget): void {
    void this.load()
      .then((launches) => launches.importSource(target))
      .catch((error: unknown) => {
        console.warn('[codex-account-history] Loading WSL history import failed:', error)
      })
  }

  visitStore(target: WslHistoryStore): void {
    void this.load()
      .then((launches) => launches.visitStore(target))
      .catch((error: unknown) => {
        console.warn('[codex-account-history] Loading WSL history recovery failed:', error)
      })
  }

  cancelImports(isCurrent?: (target: WslCodexHistoryImportTarget) => boolean): void {
    void this.instance
      ?.then((launches) => launches.cancelImports(isCurrent))
      .catch((error: unknown) => {
        console.warn(
          '[codex-account-history] Loading WSL history import cancellation failed:',
          error
        )
      })
  }
}
