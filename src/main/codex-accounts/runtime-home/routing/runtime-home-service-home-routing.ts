import { posix as pathPosix } from 'node:path'
import {
  parseWslUncPath,
  toLinuxPath,
  toWindowsWslUncPath
} from '../../../../shared/file-access/wsl-paths'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { getDefaultWslDistro, getWslHome } from '../../../wsl/discovery/distro-catalog'
import { getCachedWslHome } from '../../../wsl/discovery/wsl-home-cache'
import { isWslDistroRunning } from '../../../wsl/discovery/wsl-background-distro-gate'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath,
  syncSystemCodexResourcesIntoManagedHome
} from '../../../codex/configuration/homes/codex-home-paths'
import { syncSystemConfigIntoManagedCodexHome } from '../../../codex/configuration/settings/codex-config-mirror'
import { syncWslCodexConfigInDistro } from '../../../codex/configuration/settings/wsl-codex-config-sync'
import { codexHookService } from '../../../codex/hooks/installation/hook-service'
import { normalizeCodexRuntimeSelection } from '../../account-management/runtime-selection'
import {
  getWslSelectionKey,
  type CodexAccountSelectionTarget
} from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { hasCustomCodexHomeOverrideForLaunch } from '../../../codex/configuration/homes/codex-real-home-path'
import {
  hasRecordedLegacySharedCodexPane,
  getCodexPaneAccount
} from '../../../codex/configuration/homes/codex-pane-account-registry'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../managed-homes/host-codex-managed-home-ownership'
import { syncLegacySharedCodexConfigForRetainedPanes } from '../legacy-host/legacy-shared-config-compatibility'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { CodexRateLimitHomeResolution } from '../runtime-home-service-types'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'
import { CodexRuntimeHomeManagedHome } from './runtime-home-service-managed-home'

export abstract class CodexRuntimeHomeRouting extends CodexRuntimeHomeManagedHome {
  getHostCodexHomePathsForSessionDiscovery(): string[] {
    // Transcript polling must resolve the mirror path without creating it.
    const homes = [resolveOrcaManagedCodexHomePath()]
    if (this.isHostSystemDefaultRealHomeSelected() || this.getSelfContainedManagedHostAccount()) {
      // Include real-home history even when nested Orca inherits a managed CODEX_HOME.
      homes.push(getSystemCodexHomePath())
    }
    for (const perAccountHome of this.getManagedAccountHomesForSessionDiscovery()) {
      homes.push(perAccountHome)
    }
    return homes.filter((home, index) => homes.indexOf(home) === index)
  }

  previousHistoryStoreForPinnedHome(home: string): string | null {
    const key = normalizeRuntimePathForComparison(home)
    return isCodexHistorySharedAcrossAccounts(this.store.getSettings()) &&
      this.getManagedHostAccountHomesForSessionDiscovery().some(
        (candidate) => normalizeRuntimePathForComparison(candidate) === key
      )
      ? this.accountHistoryPasses.previousStoreHome()
      : null
  }

  /** Leave private history in place when a verified rollout pins this launch to its home. */
  async prepareAccountHistoryForPinnedHome(home: string): Promise<void> {
    if (this.previousHistoryStoreForPinnedHome(home)) {
      await this.prepareAccountHistory(home, { forLaunch: true })
    }
  }

  /** Read-only host-account home for session discovery; null means no trusted host-account home. */
  getSelectedHostAccountCodexHomePath(): string | null {
    const selfContainedAccount = this.getSelfContainedManagedHostAccount()
    return selfContainedAccount
      ? this.getTrustedSelfContainedManagedHomePath(selfContainedAccount)
      : null
  }

  /** Refuse unreadable homes so resume cannot silently select another account's alias (#STA-4422). */
  resolveSelectedHostAccountCodexHomePathForResume(): string | null {
    const selfContainedAccount = this.getSelfContainedManagedHostAccount()
    if (!selfContainedAccount) {
      return null
    }
    const resolved = this.resolveSelfContainedManagedHome(selfContainedAccount)
    if (resolved.kind === 'indeterminate') {
      throw new ManagedCodexHomeTemporarilyUnavailableError()
    }
    if (resolved.kind === 'untrusted') {
      this.clearSelfContainedManagedSelection(selfContainedAccount)
      return null
    }
    return resolved.homePath
  }

  /** Trust-gates host previews without changing WSL routing or durable account state. */
  resolveCodexManagedAccountHomeForInactiveFetch(
    account: CodexManagedAccount
  ): { kind: 'ready'; homePath: string } | { kind: 'skip' } {
    if (account.managedHomeRuntime === 'wsl' || this.getWslManagedHomePath(account)) {
      return { kind: 'ready', homePath: account.managedHomePath }
    }
    const resolved = this.resolveSelfContainedManagedHome(account)
    return resolved.kind === 'owned'
      ? { kind: 'ready', homePath: resolved.homePath }
      : { kind: 'skip' }
  }

  getRetainedHostCodexHookHomePaths(ptyIds: readonly string[]): string[] {
    const settings = this.store.getSettings()
    const homes = new Map<string, string>()
    for (const ptyId of ptyIds) {
      const record = getCodexPaneAccount(ptyId)
      if (!record || record.selectionKey !== 'host') {
        continue
      }
      if (record.homeRoute === undefined || record.homeRoute === 'shared-home') {
        const homePath = this.getRuntimeHomePath()
        homes.set(normalizeRuntimePathForComparison(homePath), homePath)
        continue
      }
      if (record.homeRoute !== 'account-home' || !record.accountId) {
        continue
      }
      const account = settings.codexManagedAccounts.find(
        (candidate) => candidate.id === record.accountId
      )
      if (!account || this.getWslManagedHomePath(account)) {
        continue
      }
      const homePath = this.getTrustedSelfContainedManagedHomePath(account)
      if (homePath) {
        homes.set(normalizeRuntimePathForComparison(homePath), homePath)
      }
    }
    return [...homes.values()]
  }

  // Custom CODEX_HOME overrides keep system-default launches on the mirror for legacy cleanup.
  isHostSystemDefaultRealHomeSelected(launchEnv?: NodeJS.ProcessEnv): boolean {
    return (
      normalizeCodexRuntimeSelection(this.store.getSettings()).host === null &&
      !hasCustomCodexHomeOverrideForLaunch(launchEnv)
    )
  }

  reconcileLegacySharedHomeForRetainedPanes(): void {
    if (!this.isHostSystemDefaultRealHomeSelected() || !hasRecordedLegacySharedCodexPane()) {
      return
    }
    this.syncLegacySharedSystemDefaultAuthForRetainedPanes()
    syncLegacySharedCodexConfigForRetainedPanes()
  }

  // A null system baseline allows one mirror-login import; recording the baseline ends eligibility.
  protected copyMirrorLoginIntoEmptySystemHome(): void {
    if (process.platform !== 'win32') {
      return
    }
    try {
      const provenance = this.resolveSharedRuntimeAuthProvenanceStatus()
      const runtimeAuth = this.readRuntimeAuthForProvenance()
      if (
        provenance.kind !== 'committed' ||
        provenance.provenance.owner !== 'system-default' ||
        provenance.provenance.authJson !== null ||
        runtimeAuth === null
      ) {
        return
      }
      const copied = this.writeSystemDefaultAuth(runtimeAuth, { expectedContents: null })
      // Record even declined copies so a later logout cannot resurrect this stale login (#5370).
      this.persistSharedRuntimeAuthProvenance({ owner: 'system-default', authJson: runtimeAuth })
      if (copied) {
        this.captureSystemDefaultSnapshot({ force: true })
      }
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to copy the mirror login into ~/.codex:', error)
    }
  }

  /** Preserve refreshed auth from retained legacy WSL panes before restart. */
  async syncActiveWslSelectionsBeforeRestart(): Promise<void> {
    if (process.platform !== 'win32') {
      return
    }
    const settings = this.store.getSettings()
    const drains: Promise<void>[] = []
    for (const [selectedDistroKey, accountId] of Object.entries(
      normalizeCodexRuntimeSelection(settings).wsl
    )) {
      if (!accountId) {
        continue
      }
      const account = this.getActiveAccount(settings.codexManagedAccounts, accountId)
      if (!account || account.managedHomeRuntime !== 'wsl') {
        continue
      }
      const distro =
        selectedDistroKey === getWslSelectionKey(null)
          ? account.wslDistro?.trim() || null
          : selectedDistroKey.trim() || null
      if (distro) {
        // Stopped distros have no live panes to drain; their next launch drains before spawning.
        drains.push(
          isWslDistroRunning(distro).then((running) =>
            running
              ? this.startLegacyWslAuthDrain({ runtime: 'wsl', wslDistro: distro })
              : undefined
          )
        )
      }
    }
    await Promise.all(drains)
  }

  protected getWslSystemCodexHomePath(
    target: CodexAccountSelectionTarget,
    { probeHome = true }: { probeHome?: boolean } = {}
  ): string | null {
    if (process.platform !== 'win32') {
      return null
    }
    const distro = target.wslDistro?.trim() || getDefaultWslDistro()
    if (!distro) {
      return null
    }
    // Null (unknown home) means the guest's own ~/.codex, which is the system default anyway.
    const home = probeHome ? getWslHome(distro) : (getCachedWslHome(distro) ?? null)
    if (home && /^[A-Za-z]:[\\/]/.test(home)) {
      const linuxHome = toLinuxPath(home).trim()
      return linuxHome.startsWith('/')
        ? toWindowsWslUncPath(pathPosix.join(linuxHome, '.codex'), distro)
        : null
    }
    return home ? this.joinWslPath(home, '.codex') : null
  }

  /** Syncs settings and instructions inside the distro (one helper run) before Codex spawns. */
  protected async syncWslConfigAndGlobalInstructionsForLaunch(
    target: CodexAccountSelectionTarget,
    runtimeHomePath: string | null
  ): Promise<void> {
    const runtimeHome = runtimeHomePath ? parseWslUncPath(runtimeHomePath) : null
    if (!runtimeHomePath || !runtimeHome) {
      return
    }
    const distro = runtimeHome.distro || target.wslDistro?.trim() || getDefaultWslDistro()
    if (!distro) {
      return
    }
    const systemHomePath = this.getWslSystemCodexHomePath({ runtime: 'wsl', wslDistro: distro })
    const systemHome = systemHomePath ? parseWslUncPath(systemHomePath) : null
    if (!systemHome || systemHome.linuxPath === runtimeHome.linuxPath) {
      return
    }
    await syncWslCodexConfigInDistro({
      distro,
      linuxSystemHome: systemHome.linuxPath,
      homes: [{ runtimeHomePath, linuxRuntimeHome: runtimeHome.linuxPath }],
      forLaunch: true
    })
  }

  // A skipped poll needs a distinct result: null routes the fetcher to system default (#STA-4422).
  prepareForRateLimitFetch(
    target?: CodexAccountSelectionTarget,
    pinnedWslDistro?: string
  ): CodexRateLimitHomeResolution {
    if (target?.runtime === 'wsl') {
      return this.getPreparedWslRateLimitHome(target, pinnedWslDistro)
    }
    const selfContainedAccount = this.getSelfContainedManagedHostAccount()
    if (selfContainedAccount) {
      const resolved = this.resolveSelfContainedManagedHome(selfContainedAccount)
      if (resolved.kind === 'owned') {
        // Quota probes read account auth in place; resource synchronization belongs to launch prep.
        return {
          kind: 'ready',
          codexHomePath: resolved.homePath,
          readingAccount: { accountId: selfContainedAccount.id, runtime: 'host', wslDistro: null }
        }
      }
      if (resolved.kind === 'indeterminate') {
        return { kind: 'skip' }
      }
      this.clearSelfContainedManagedSelection(selfContainedAccount)
    }
    if (this.isHostSystemDefaultRealHomeSelected()) {
      this.copyMirrorLoginIntoEmptySystemHome()
      if (hasRecordedLegacySharedCodexPane()) {
        this.syncLegacySharedSystemDefaultAuthForRetainedPanes()
      }
      // Pin the native home so nested Orca cannot inherit a managed-home OAuth conflict (#5370).
      return {
        kind: 'ready',
        codexHomePath: getSystemCodexHomePath(),
        readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
      }
    }
    this.syncMirrorForReadOnlyAppServer()
    const codexHomePath = this.getRuntimeHomePath()
    // With no host account selected, the sync just gave the mirror System default's login.
    return normalizeCodexRuntimeSelection(this.store.getSettings()).host === null
      ? {
          kind: 'ready',
          codexHomePath,
          readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
        }
      : { kind: 'ready', codexHomePath }
  }

  /** Sync shared-mirror credentials for catalog probes; per-account homes already own their auth. */
  async prepareHostCodexHomeForReadOnlyAppServer(
    homePath: string,
    launchEnv?: NodeJS.ProcessEnv
  ): Promise<void> {
    const mirrorHome = resolveOrcaManagedCodexHomePath()
    if (
      this.getSelfContainedManagedHostAccount() ||
      normalizeRuntimePathForComparison(homePath) !== normalizeRuntimePathForComparison(mirrorHome)
    ) {
      return
    }
    this.syncForCurrentSelection(undefined, launchEnv)
    syncSystemCodexResourcesIntoManagedHome()
    // Launch preparation already mirrored these exact files; repeating it costs a full TOML merge.
    if (!(await codexHookService.isConfigPreparationCurrent(mirrorHome))) {
      syncSystemConfigIntoManagedCodexHome()
    }
  }

  private syncMirrorForReadOnlyAppServer(launchEnv?: NodeJS.ProcessEnv): void {
    this.syncForCurrentSelection(undefined, launchEnv)
    syncSystemCodexResourcesIntoManagedHome()
    syncSystemConfigIntoManagedCodexHome()
  }
}
