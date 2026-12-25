import { join, win32 as pathWin32 } from 'node:path'
import {
  parseWslUncPath,
  toLinuxPath,
  toWindowsWslUncPath
} from '../../../../shared/file-access/wsl-paths'
import { getSelectedCodexAccountIdForTarget } from '../../account-management/runtime-selection'
import {
  getCodexSelectionLaneKey,
  type CodexAccountSelectionTarget
} from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { getDefaultWslDistro, getWslHome } from '../../../wsl/discovery/distro-catalog'
import { hasRecordedLegacyWslCodexPane } from '../../../codex/configuration/homes/codex-pane-account-registry'
import type { PaneStartWatch } from '../../legacy-wsl-auth-drain/pane-start-watch'
import type {
  LegacyWslAuthDrainStartOptions,
  LegacyWslRuntimeAuthDestinationResult
} from '../../legacy-wsl-auth-drain/legacy-wsl-auth-drain-outcomes'
import type { WslCodexAuthRead } from './wsl-codex-auth-batch-reader'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { CodexRateLimitHomeResolution } from '../runtime-home-service-types'
import { CodexRuntimeHomeState } from '../runtime-home-service-state'
import { findManagedAccountForRuntimeAuth, getWslManagedHomeIdentity } from './wsl-managed-accounts'
import { codexAuthMatchesSystemDefaultIdentity } from '../../credentials/codex-auth-identity'

export abstract class CodexRuntimeHomeWsl extends CodexRuntimeHomeState {
  protected getActiveAccount(
    accounts: CodexManagedAccount[],
    activeAccountId: string | null
  ): CodexManagedAccount | null {
    if (!activeAccountId) {
      return null
    }
    return accounts.find((account) => account.id === activeAccountId) ?? null
  }

  protected getPreparedWslRateLimitHome(
    target: CodexAccountSelectionTarget,
    pinnedWslDistro?: string
  ): CodexRateLimitHomeResolution {
    // Unpinned polls pin the resolved default, as they always read that distro's lane.
    const distro = pinnedWslDistro ?? this.resolveWslDefaultTarget(target).wslDistro?.trim()
    const home = this.resolveWslCodexHomeForSelection(target, {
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
  protected getWslCodexHomePathForSelection(
    target: CodexAccountSelectionTarget,
    options: { probeHome?: boolean; pinnedWslDistro?: string } = {}
  ): string | null {
    return this.resolveWslCodexHomeForSelection(target, options).path
  }

  /** `account` is set only when the path is that account's own home, not a System default fallback. */
  private resolveWslCodexHomeForSelection(
    target: CodexAccountSelectionTarget,
    options: { probeHome?: boolean; pinnedWslDistro?: string }
  ): { path: string | null; account: CodexManagedAccount | null } {
    const settings = this.store.getSettings()
    const pathTarget: CodexAccountSelectionTarget = options.pinnedWslDistro
      ? { runtime: 'wsl', wslDistro: options.pinnedWslDistro }
      : this.resolveWslDefaultTarget(target)
    // A pin names the distro, so the account is that distro's lane, exactly as launch reads it.
    const account = this.getActiveAccount(
      settings.codexManagedAccounts,
      getSelectedCodexAccountIdForTarget(settings, options.pinnedWslDistro ? pathTarget : target)
    )
    if (account) {
      const accountHome = this.getWslLaunchCodexHomePath(account, pathTarget.wslDistro?.trim())
      if (accountHome) {
        return { path: accountHome, account }
      }
    }
    return {
      path: this.getWslSystemCodexHomePath(options.pinnedWslDistro ? pathTarget : target, options),
      account: null
    }
  }

  protected getWslLaunchCodexHomePath(
    account: CodexManagedAccount,
    targetDistro: string | undefined
  ): string | null {
    const wslHome = getWslManagedHomeIdentity(account)
    if (!wslHome) {
      return null
    }
    const accountDistro = wslHome.distro
    if (targetDistro && accountDistro.toLowerCase() !== targetDistro.toLowerCase()) {
      return null
    }
    if (/^[A-Za-z]:[\\/]/.test(account.managedHomePath)) {
      return toWindowsWslUncPath(wslHome.linuxHomePath, accountDistro)
    }
    return account.managedHomePath || toWindowsWslUncPath(wslHome.linuxHomePath, accountDistro)
  }

  protected startLegacyWslAuthDrain(
    target: CodexAccountSelectionTarget,
    options: LegacyWslAuthDrainStartOptions & { paneStartWatch?: PaneStartWatch } = {}
  ): Promise<void> {
    if (process.platform !== 'win32') {
      return Promise.resolve()
    }
    const distro = target.wslDistro?.trim() || getDefaultWslDistro()
    if (!distro) {
      return Promise.resolve()
    }
    const guestHome = getWslHome(distro)
    const guestHomeLinuxPath = guestHome ? toLinuxPath(guestHome).trim() : ''
    if (!guestHomeLinuxPath.startsWith('/')) {
      return Promise.resolve()
    }
    let legacyPanePresent = true
    try {
      legacyPanePresent = hasRecordedLegacyWslCodexPane(getCodexSelectionLaneKey(target))
    } catch (error) {
      // Unknown pane liveness preserves source auth while allowing promotion before direct-home launch.
      console.warn('[codex-wsl-auth-drain] Pane registry unavailable; preserving source:', error)
    }
    return import('../../legacy-wsl-auth-drain/legacy-wsl-runtime-auth-drain')
      .then(({ startLegacyWslRuntimeAuthDrain }) =>
        startLegacyWslRuntimeAuthDrain(
          {
            distro,
            guestHomeLinuxPath,
            legacyPanePresent,
            resolveDestination: (runtimeAuthContents) =>
              this.resolveLegacyWslAuthDestination(distro, runtimeAuthContents)
          },
          options
        )
      )
      .catch((error: unknown) => {
        const watch = options.paneStartWatch
        if (!watch) {
          throw error
        }
        return this.drainAfterSlowWslStart(target, { watch, distro, guestHomeLinuxPath, error })
      })
  }

  /** Once WSL answers, does what a retry would, unless there is no old login to move. */
  private async drainAfterSlowWslStart(
    target: CodexAccountSelectionTarget,
    failed: { watch: PaneStartWatch; distro: string; guestHomeLinuxPath: string; error: unknown }
  ): Promise<void> {
    const { waitForSlowWslStart } = await import('../../legacy-wsl-auth-drain/slow-wsl-start-wait')
    let { drainNeeded } = await waitForSlowWslStart(failed)
    if (!drainNeeded) {
      const [{ runningLegacyWslRuntimeAuthDrain }, { LegacyWslInspectNotStartedError }] =
        await Promise.all([
          import('../../legacy-wsl-auth-drain/legacy-wsl-runtime-auth-drain'),
          import('../../legacy-wsl-auth-drain/legacy-wsl-runtime-auth-inspect-outcome')
        ])
      // Someone else's drain may still be moving the login that was not in its old place.
      await runningLegacyWslRuntimeAuthDrain(failed.distro)?.catch((error: unknown) => {
        drainNeeded = !(error instanceof LegacyWslInspectNotStartedError)
      })
    }
    failed.watch.signal.throwIfAborted()
    if (drainNeeded) {
      await this.startLegacyWslAuthDrain(target, {
        throwOnFailure: true,
        unknownError: failed.error
      })
    }
    failed.watch.signal.throwIfAborted()
  }

  protected async resolveLegacyWslAuthDestination(
    distro: string,
    runtimeAuthContents: string
  ): Promise<LegacyWslRuntimeAuthDestinationResult> {
    const accountHomes = this.store.getSettings().codexManagedAccounts.flatMap((account) => {
      const wslHome = getWslManagedHomeIdentity(account)
      return wslHome?.distro.toLowerCase() === distro.toLowerCase()
        ? [{ account, linuxPath: wslHome.linuxHomePath }]
        : []
    })
    const accounts = accountHomes.map(({ account }) => account)
    const systemHome = this.getWslSystemCodexHomePath({ runtime: 'wsl', wslDistro: distro })
    const parsedSystemHome = systemHome ? parseWslUncPath(systemHome) : null
    let reads: WslCodexAuthRead[]
    try {
      const { readWslCodexAuths } = await import('./wsl-codex-auth-batch-reader')
      reads = await readWslCodexAuths(distro, [
        ...accountHomes.map(({ linuxPath }) => linuxPath),
        ...(parsedSystemHome ? [parsedSystemHome.linuxPath] : [])
      ])
    } catch {
      reads = accountHomes.map(() => ({ kind: 'unreadable' }))
      if (parsedSystemHome) {
        reads.push({ kind: 'unreadable' })
      }
    }
    const authReads = new Map<string, WslCodexAuthRead>(
      accountHomes.map(({ account }, index) => [account.id, reads[index] ?? { kind: 'unreadable' }])
    )
    const match = findManagedAccountForRuntimeAuth(runtimeAuthContents, accounts, authReads)
    if (match.kind === 'ambiguous') {
      return null
    }
    if (match.kind === 'matched') {
      const accountHome = accountHomes.find(({ account }) => account.id === match.account.id)
      if (!accountHome) {
        return null
      }
      return {
        authContents: match.managedAuthContents,
        linuxHomePath: accountHome.linuxPath
      }
    }

    if (!systemHome || !parsedSystemHome) {
      return null
    }
    const systemAuth = reads[accountHomes.length] ?? { kind: 'unreadable' }
    if (systemAuth.kind !== 'present') {
      return systemAuth.kind === 'missing' ? 'no-matching-login' : null
    }
    return codexAuthMatchesSystemDefaultIdentity(runtimeAuthContents, systemAuth.contents)
      ? { authContents: systemAuth.contents, linuxHomePath: parsedSystemHome.linuxPath }
      : 'no-matching-login'
  }

  protected joinWslPath(basePath: string, ...segments: string[]): string {
    return parseWslUncPath(basePath)
      ? pathWin32.join(basePath, ...segments)
      : join(basePath, ...segments)
  }

  protected resolveWslDefaultTarget(
    target: CodexAccountSelectionTarget
  ): CodexAccountSelectionTarget {
    if (target.runtime !== 'wsl' || target.wslDistro?.trim()) {
      return target
    }
    const defaultDistro = getDefaultWslDistro()
    return defaultDistro ? { runtime: 'wsl', wslDistro: defaultDistro } : target
  }
}
