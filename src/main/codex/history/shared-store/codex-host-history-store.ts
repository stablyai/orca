import { dirname, join } from 'node:path'
import {
  getOrcaUserDataPath,
  getSystemCodexHomePath,
  resolveOrcaCodexHistoryStoreHome
} from '../../configuration/homes/codex-home-paths'
import type { CodexAccountHistoryShareResult } from './codex-account-history-links'

type HostHistoryPassOutcome =
  | CodexAccountHistoryShareResult
  | 'unshared'
  | 'store-unavailable'
  | 'failed'

export class CodexHostHistoryStore {
  constructor(readonly isolated: boolean) {}

  home = (): string =>
    this.isolated ? resolveOrcaCodexHistoryStoreHome() : getSystemCodexHomePath()

  previousHome = (): string =>
    this.isolated ? getSystemCodexHomePath() : resolveOrcaCodexHistoryStoreHome()

  private stateDir = (): string =>
    this.isolated ? dirname(this.home()) : join(getOrcaUserDataPath(), 'codex-account-history')

  indexPendingDir = (): string => join(this.stateDir(), 'index-pending')
  importLedgerPath = (): string => join(this.stateDir(), 'import-ledger.json')

  async prepareAccount(accountHome: string, shared: boolean): Promise<HostHistoryPassOutcome> {
    const storeHome = this.home()
    const previousStoreHome = this.previousHome()
    const onWarning = (error: unknown): void => {
      console.warn('[codex-account-history] Account history was not fully shared:', error)
    }
    const { detachCodexAccountHistoryStore, shareCodexAccountHistory, unshareCodexAccountHistory } =
      await import('./codex-account-history-links')
    try {
      if (
        !(await detachCodexAccountHistoryStore({
          accountHome,
          storeHome: previousStoreHome,
          onWarning
        }))
      ) {
        return 'store-unavailable'
      }
    } catch (error) {
      onWarning(error)
      return 'store-unavailable'
    }
    try {
      if (!shared) {
        return (await unshareCodexAccountHistory({ accountHome, storeHome, onWarning }))
          ? 'unshared'
          : 'incomplete'
      }
      return await shareCodexAccountHistory({
        accountHome,
        storeHome,
        sqliteHome: !this.isolated && process.env.CODEX_SQLITE_HOME?.trim() ? null : storeHome,
        forceSqliteHome: this.isolated,
        indexPendingDir: this.indexPendingDir(),
        platform: process.platform,
        onWarning
      })
    } catch (error) {
      onWarning(error)
      return 'failed'
    }
  }
}
