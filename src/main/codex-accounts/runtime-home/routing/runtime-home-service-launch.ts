import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { resolveHostCodexSessionSourceHome } from '../../../codex/history/rollouts/codex-session-source-home'
import { startSystemCodexSessionBridgeInBackground } from '../../../codex/history/bridges/codex-session-bridge'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'
import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath,
  syncSystemCodexResourcesIntoManagedHome
} from '../../../codex/configuration/homes/codex-home-paths'
import { syncSystemConfigIntoManagedCodexHome } from '../../../codex/configuration/settings/codex-config-mirror'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { normalizeCodexRuntimeSelection } from '../../account-management/runtime-selection'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { hasCustomCodexHomeOverrideForLaunch } from '../../../codex/configuration/homes/codex-real-home-path'
import {
  markCodexSessionBackfillMarkerNeedsFullScan,
  markCodexSessionBackfillMarkerPending
} from '../../../codex/history/backfill/codex-session-backfill-marker'
import { resolveCodexSessionBackfillPaths } from '../../../codex/history/backfill/codex-session-backfill-paths'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../managed-homes/host-codex-managed-home-ownership'
import {
  resolveHostLaunchHomeReadOnlyAsync,
  type ResolvedHostLaunchHome
} from './self-contained-managed-home-resolution'
import {
  assertStableHostLaunchHome,
  prepareHostAccountHistoryForLaunch,
  prepareHostManagedAccountLaunch,
  type VerifiedStableHostLaunchHome
} from './runtime-home-launch-fencing'
import { getWslManagedHomePath } from '../wsl/wsl-managed-accounts'
import { CodexRuntimeHomeRouting } from './runtime-home-service-home-routing'
import { blockedWslDistroForExec } from '../../../wsl/discovery/wsl-background-exec-gate'
import { getWslHomeAsync } from '../../../wsl/discovery/distro-catalog'
import type { CodexHomeLaunchOptions } from '../runtime-home-service-types'

export abstract class CodexRuntimeHomeLaunch extends CodexRuntimeHomeRouting {
  protected initializeLastSyncedState(): void {
    const settings = this.store.getSettings()
    const activeAccount = this.getActiveAccount(
      settings.codexManagedAccounts,
      normalizeCodexRuntimeSelection(settings).host
    )
    // WSL selection must not make cold-start reconciliation treat host auth as previously managed.
    this.lastSyncedAccountId = getWslManagedHomePath(activeAccount)
      ? null
      : normalizeCodexRuntimeSelection(settings).host
  }

  /** Prepare the launch home without waiting for background history bridging. */
  prepareForCodexLaunch(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions
  ): Promise<string | null> {
    return this.prepareForCodexLaunchInternal(target, launchEnv, options, false)
  }

  private async prepareForCodexLaunchInternal(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions,
    ensureHistoryPrepared = false
  ): Promise<string | null> {
    const assertStableHome = (): Promise<VerifiedStableHostLaunchHome | null> =>
      options?.assertHome
        ? assertStableHostLaunchHome({
            assertHome: options.assertHome,
            resolveReadOnly: () => this.resolveHostCodexHomeForLaunchReadOnlyAsync(launchEnv, true)
          })
        : Promise.resolve(null)
    const sharedBefore = isCodexHistorySharedAcrossAccounts(this.store.getSettings())
    const initialStableHome = await assertStableHome()
    if (
      options?.assertHome &&
      options.reusePreparedLaunch &&
      isCodexHistorySharedAcrossAccounts(this.store.getSettings()) !== sharedBefore
    ) {
      throw launchAccountFencedError()
    }
    if (target?.runtime === 'wsl') {
      const wslTarget = this.resolveWslDefaultTarget(target)
      const homePath = this.getWslCodexHomePathForSelection(wslTarget)
      this.startLegacyWslAuthDrain(wslTarget)
      // No caller prepares a WSL launch synchronously; the async path awaits this sync.
      void this.syncWslConfigAndGlobalInstructionsForLaunch(wslTarget, homePath)
      void this.prepareWslAccountHistory(wslTarget, homePath)
      return homePath
    }
    const hadSelfContainedAccount =
      Boolean(initialStableHome?.selfContained) ||
      this.getSelfContainedManagedHostAccount() !== null
    const perAccountHome = await prepareHostManagedAccountLaunch({
      options,
      sharedBefore,
      initialStableHome,
      getSelfContainedAccount: () => this.getSelfContainedManagedHostAccount(),
      isHistoryShared: () => isCodexHistorySharedAcrossAccounts(this.store.getSettings()),
      isPreparedForLaunch: (homePath, shared) =>
        this.accountHistoryPasses.isPreparedForLaunch(homePath, shared),
      ensureHistoryPrepared:
        ensureHistoryPrepared && !options?.assertHome
          ? (homePath) => this.prepareAccountHistory(homePath, { forLaunch: true })
          : undefined,
      resolveSelfContainedHomeAsync: (account) =>
        this.resolveSelfContainedManagedHomeAsync(account),
      prepareManagedHome: (account, unavailable, deferConfigSync, assertHome, preResolved) =>
        this.prepareSelfContainedManagedHomeForLaunch(
          account,
          unavailable,
          deferConfigSync,
          assertHome,
          preResolved
        )
    })
    if (perAccountHome) {
      return perAccountHome
    }
    if (options?.assertHome && hadSelfContainedAccount) {
      await assertStableHome()
    }
    if (this.isHostSystemDefaultRealHomeSelected(launchEnv)) {
      // Null leaves CODEX_HOME uninjected; refresh the retired mirror only for retained panes.
      this.copyMirrorLoginIntoEmptySystemHome()
      this.reconcileLegacySharedHomeForRetainedPanes()
      return null
    }
    this.invalidateBackfillAfterManagedSystemDefaultLaunch(launchEnv)
    this.syncForCurrentSelection(target, launchEnv)
    if (options?.assertHome) {
      await assertStableHome()
    }
    syncSystemCodexResourcesIntoManagedHome()
    if (options?.reusePreparedLaunch) {
      return this.homeLayout.getRuntimeHomePath()
    }
    if (options?.deferConfigSync) {
      options.deferConfigSync({
        runtimeHomePath: getOrcaManagedCodexHomePath(),
        systemHomePath: getSystemCodexHomePath()
      })
    } else {
      syncSystemConfigIntoManagedCodexHome()
    }
    // Keep large history scans off the launch path.
    if (
      isCodexHistorySharedAcrossAccounts(this.store.getSettings()) &&
      !this.isHostHistorySourceInWsl()
    ) {
      void startSystemCodexSessionBridgeInBackground(
        {},
        resolveHostCodexSessionSourceHome(this.store.getSettings())
      )
    }
    return this.homeLayout.getRuntimeHomePath()
  }

  private resolveUntrustedManagedFallbackHomeReadOnly(env?: NodeJS.ProcessEnv): string | null {
    // Predict launch's route after deselection while leaving the selection untouched.
    return hasCustomCodexHomeOverrideForLaunch(env) ? resolveOrcaManagedCodexHomePath() : null
  }

  private resolveNonManagedHostHomeReadOnly(env?: NodeJS.ProcessEnv): string | null {
    // Avoid getRuntimeHomePath(), which creates the mirror directory.
    return this.isHostSystemDefaultRealHomeSelected(env) ? null : resolveOrcaManagedCodexHomePath()
  }

  private resolveHostCodexHomeForLaunchReadOnlyAsync(
    launchEnv?: NodeJS.ProcessEnv,
    failOnDrift = false
  ): Promise<ResolvedHostLaunchHome> {
    return resolveHostLaunchHomeReadOnlyAsync({
      getSelfContainedAccount: () => this.getSelfContainedManagedHostAccount(),
      resolveSelfContainedHomeAsync: (a) => this.resolveSelfContainedManagedHomeAsync(a),
      resolveNonManagedHome: () => this.resolveNonManagedHostHomeReadOnly(launchEnv),
      resolveUntrustedFallbackHome: () =>
        this.resolveUntrustedManagedFallbackHomeReadOnly(launchEnv),
      failOnDrift
    })
  }

  /** Resolve the launch home without side effects for catalog reads; null means real ~/.codex. */
  resolveHostCodexHomePathForLaunchReadOnly(launchEnv?: NodeJS.ProcessEnv): string | null {
    const account = this.getSelfContainedManagedHostAccount()
    if (!account) {
      return this.resolveNonManagedHostHomeReadOnly(launchEnv)
    }
    const resolved = this.resolveSelfContainedManagedHome(account)
    if (resolved.kind === 'owned') {
      return resolved.homePath
    }
    if (resolved.kind === 'indeterminate') {
      // Keep reads under the selected account; an unreadable home cannot imply system default.
      throw new ManagedCodexHomeTemporarilyUnavailableError()
    }
    return this.resolveUntrustedManagedFallbackHomeReadOnly(launchEnv)
  }

  /** Resolves synchronously when no managed host account is selected, and asynchronously otherwise. */
  resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(
    launchEnv?: NodeJS.ProcessEnv
  ): string | null | Promise<string | null> {
    if (!this.getSelfContainedManagedHostAccount()) {
      return this.resolveNonManagedHostHomeReadOnly(launchEnv)
    }
    return this.resolveHostCodexHomeForLaunchReadOnlyAsync(launchEnv).then((res) => res.homePath)
  }

  async prepareForCodexLaunchAsync(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions
  ): Promise<string | null> {
    if (options?.reusePreparedLaunch) {
      if (target?.runtime === 'wsl') {
        throw launchAccountFencedError()
      }
      return this.prepareForCodexLaunch(target, launchEnv, options)
    }
    if (options?.assertHome) {
      await assertStableHostLaunchHome({
        assertHome: options.assertHome,
        resolveReadOnly: () => this.resolveHostCodexHomeForLaunchReadOnlyAsync(launchEnv, true)
      })
    }
    if (target?.runtime !== 'wsl') {
      await prepareHostAccountHistoryForLaunch({
        assertHome: options?.assertHome,
        getSelfContainedAccount: () => this.getSelfContainedManagedHostAccount(),
        resolveSelfContainedHomeAsync: (account) =>
          this.resolveSelfContainedManagedHomeAsync(account),
        isHistoryShared: () => isCodexHistorySharedAcrossAccounts(this.store.getSettings()),
        prepareAccountHistory: (accountHome) =>
          this.prepareAccountHistory(accountHome, { forLaunch: true })
      })
      this.prepareAllAccountHistoryInBackground()
      this.importCodexHistoryInBackground()
      return this.prepareForCodexLaunchInternal(target, launchEnv, options, true)
    }
    const wslTarget = this.resolveWslDefaultTarget(target)
    // A passive restore reaches this before its hold (#35813); the probe, drain, sync and bridge
    // below would each start a stopped distro. A user act passes and does them all.
    if (await blockedWslDistroForExec(wslTarget.wslDistro)) {
      return this.getWslCodexHomePathForSelection(wslTarget, { probeHome: false })
    }
    const distro = wslTarget.wslDistro?.trim()
    if (distro && process.platform === 'win32') {
      // Warm the guest-home cache off the main thread, so the sync reads below skip a 5 s wsl.exe.
      await getWslHomeAsync(distro)
    }
    let homePath = this.getWslCodexHomePathForSelection(wslTarget)
    // Drain potentially fresher retired-home credentials before the first direct-home spawn.
    await this.startLegacyWslAuthDrain(wslTarget, { throwOnFailure: true, ...options })
    // Again: the account can be switched during a slow WSL start.
    homePath &&= this.getWslCodexHomePathForSelection(wslTarget)
    // Codex must start on linked history (and the guest's sqlite_home line) in this home.
    await this.prepareWslAccountHistory(wslTarget, homePath)
    // WSL moves aren't counted, but an install with only WSL homes still reports how many.
    this.accountHistoryPasses.reportMoves()
    await this.syncWslConfigAndGlobalInstructionsForLaunch(wslTarget, homePath)
    return homePath
  }

  beginHostSystemDefaultSessionMigrationLaunch(
    codexHomePath: string | null,
    options: { reattached?: boolean; launchEnv?: NodeJS.ProcessEnv } = {}
  ): boolean | null {
    // A WSL source still reaches invalidation, which records the full scan its launch will owe.
    if (
      !this.isHostSystemDefaultSessionMigrationRouteSelected() ||
      (!codexHomePath && !options.reattached) ||
      (codexHomePath &&
        normalizeRuntimePathForComparison(codexHomePath) !==
          normalizeRuntimePathForComparison(this.homeLayout.getRuntimeHomePath()))
    ) {
      return null
    }
    // An older pass can clear launch preparation while PTY spawn awaits recovery.
    return this.invalidateBackfillAfterManagedSystemDefaultLaunch(
      options.reattached && !codexHomePath ? undefined : options.launchEnv
    )
  }

  isHostSystemDefaultSessionMigrationEligible(): boolean {
    return (
      this.isHostSystemDefaultSessionMigrationRouteSelected() && !this.isHostHistorySourceInWsl()
    )
  }

  private isHostSystemDefaultSessionMigrationRouteSelected(): boolean {
    return (
      normalizeCodexRuntimeSelection(this.store.getSettings()).host === null &&
      !hasCustomCodexHomeOverrideForLaunch()
    )
  }

  prepareHostSystemDefaultSessionMigrationPass(
    fullScanRequired = false,
    newFullScanRequest = false
  ): boolean {
    if (this.isHostHistorySourceInWsl()) {
      return false
    }
    const paths = resolveCodexSessionBackfillPaths(
      resolveHostCodexSessionSourceHome(this.store.getSettings())
    )
    const target = normalizeRuntimePathForComparison(paths.systemSessionsRoot)
    if (
      this.hostSystemDefaultSessionMigrationPending &&
      this.pendingHostSystemDefaultSessionMigrationTarget !== target
    ) {
      this.pendingHostSystemDefaultSessionMigrationNeedsFullScan = true
      this.pendingHostSystemDefaultSessionMigrationTarget = target
    }
    this.pendingHostSystemDefaultSessionMigrationNeedsFullScan ||= fullScanRequired
    if (this.pendingHostSystemDefaultSessionMigrationNeedsFullScan) {
      markCodexSessionBackfillMarkerNeedsFullScan(paths.markerPath, newFullScanRequest)
    }
    // Persist launch debt so force-quit recovery resumes the bounded walk.
    const markerOwesFullScan = markCodexSessionBackfillMarkerPending(
      paths.markerPath,
      paths.systemSessionsRoot
    )
    // Carry durable full-scan demand across restarts.
    this.pendingHostSystemDefaultSessionMigrationNeedsFullScan ||= markerOwesFullScan
    return this.pendingHostSystemDefaultSessionMigrationNeedsFullScan
  }

  finishHostSystemDefaultSessionMigrationPass(): void {
    this.hostSystemDefaultSessionMigrationPending = false
    this.pendingHostSystemDefaultSessionMigrationNeedsFullScan = false
    this.pendingHostSystemDefaultSessionMigrationTarget = null
  }
}
