import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { Store } from '../../../persistence/loading-store/store'
import {
  findCodexAccount,
  getSelectedCodexAccountIdForTarget
} from '../../account-management/runtime-selection'
import type { CodexRateLimitHomeResolution } from '../runtime-home-service-types'
import {
  getWslAccountCodexHomePath,
  getWslSystemCodexHomePath,
  resolveWslDefaultTarget
} from './wsl-codex-home-paths'

/** The home Codex uses in a distro: its selected account's, or the guest's own ~/.codex. */
export class WslCodexHomes {
  constructor(private readonly store: Pick<Store, 'getSettings'>) {}

  getRateLimitHome(
    target: CodexAccountSelectionTarget,
    pinnedWslDistro?: string
  ): CodexRateLimitHomeResolution {
    // Unpinned polls pin the resolved default, as they always read that distro's lane.
    const distro = pinnedWslDistro ?? resolveWslDefaultTarget(target).wslDistro?.trim()
    const home = this.resolveSelectedHome(target, {
      pinnedWslDistro: distro || undefined
    })
    return {
      kind: 'ready',
      codexHomePath: home.path,
      ...(distro && home.path
        ? {
            readingAccount: {
              accountId: home.account?.id ?? null,
              runtime: 'wsl',
              wslDistro: distro
            }
          }
        : {})
    }
  }

  /**
   * `probeHome: false` never runs wsl.exe for the guest home: an uncached one reads as unknown.
   * `pinnedWslDistro` names the distro for paths, probes and the account lane, as launch's target does.
   */
  getSelectedHomePath(
    target: CodexAccountSelectionTarget,
    options: { probeHome?: boolean; pinnedWslDistro?: string } = {}
  ): string | null {
    return this.resolveSelectedHome(target, options).path
  }

  /** `account` is set only when the path is that account's own home, not a System default fallback. */
  private resolveSelectedHome(
    target: CodexAccountSelectionTarget,
    options: { probeHome?: boolean; pinnedWslDistro?: string }
  ): { path: string | null; account: CodexManagedAccount | null } {
    const settings = this.store.getSettings()
    const pathTarget: CodexAccountSelectionTarget = options.pinnedWslDistro
      ? { runtime: 'wsl', wslDistro: options.pinnedWslDistro }
      : resolveWslDefaultTarget(target)
    // A pin names the distro, so the account is that distro's lane, exactly as launch reads it.
    const account = findCodexAccount(
      settings.codexManagedAccounts,
      getSelectedCodexAccountIdForTarget(settings, options.pinnedWslDistro ? pathTarget : target)
    )
    if (account) {
      const accountHome = getWslAccountCodexHomePath(account, pathTarget.wslDistro?.trim())
      if (accountHome) {
        return { path: accountHome, account }
      }
    }
    return {
      path: getWslSystemCodexHomePath(options.pinnedWslDistro ? pathTarget : target, options),
      account: null
    }
  }
}
