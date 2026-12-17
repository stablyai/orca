import { resolveHostCodexSessionSourceHome } from '../../../codex/history/rollouts/codex-session-source-home'
import { startSystemCodexSessionBridgeInBackground } from '../../../codex/history/bridges/codex-session-bridge'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'
import * as codexHomePaths from '../../../codex/configuration/homes/codex-home-paths'
import { syncSystemConfigIntoManagedCodexHome } from '../../../codex/configuration/settings/codex-config-mirror'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { normalizeCodexRuntimeSelection } from '../../account-management/runtime-selection'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { hasCustomCodexHomeOverrideForLaunch } from '../../../codex/configuration/homes/codex-real-home-path'
import * as backfillMarker from '../../../codex/history/backfill/codex-session-backfill-marker'
import { resolveCodexSessionBackfillPaths } from '../../../codex/history/backfill/codex-session-backfill-paths'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../managed-homes/host-codex-managed-home-ownership'
import { CodexRuntimeHomeRouting } from './runtime-home-service-home-routing'
import { blockedWslDistroForExec } from '../../../wsl/discovery/wsl-background-exec-gate'
import { getWslHomeAsync } from '../../../wsl/discovery/distro-catalog'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { CodexHomeLaunchOptions } from '../runtime-home-service-types'

type ExplicitCodexHomeLaunchOptions = CodexHomeLaunchOptions & { targetAccountId?: string | null }

const codexAccountIdentity = (a: CodexManagedAccount): string =>
  `${a.id}\0${a.email}\0${a.managedHomePath}\0${a.createdAt}\0${a.lastAuthenticatedAt}\0${a.providerAccountId ?? ''}\0${a.workspaceAccountId ?? ''}`

export abstract class CodexRuntimeHomeLaunch extends CodexRuntimeHomeRouting {
  protected initializeLastSyncedState(): void {
    const settings = this.store.getSettings()
    const activeAccount = this.getActiveAccount(
      settings.codexManagedAccounts,
      normalizeCodexRuntimeSelection(settings).host
    )
    // WSL selection must not make cold-start reconciliation treat host auth as previously managed.
    this.lastSyncedAccountId = this.getWslManagedHomePath(activeAccount)
      ? null
      : normalizeCodexRuntimeSelection(settings).host
  }

  /** Prepare the launch home without waiting for background history bridging. */
  prepareForCodexLaunch(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: ExplicitCodexHomeLaunchOptions
  ): string | null {
    if (options?.targetAccountId !== undefined) {
      return this.prepareExplicitHost(options.targetAccountId, target, launchEnv, options)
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
    const selfContainedAccount = this.getSelfContainedManagedHostAccount()
    if (selfContainedAccount) {
      const perAccountHome = this.prepareSelfContainedManagedHomeForLaunch(
        selfContainedAccount,
        options?.unavailableManagedHomePath,
        options?.deferConfigSync
      )
      if (perAccountHome) {
        return perAccountHome
      }
    }
    if (this.isHostSystemDefaultRealHomeSelected(launchEnv)) {
      // Null leaves CODEX_HOME uninjected; refresh the retired mirror only for retained panes.
      return this.prepareExplicitSystemDefault()
    }
    this.invalidateBackfillAfterManagedSystemDefaultLaunch(launchEnv)
    this.syncForCurrentSelection(target, launchEnv)
    this.syncManagedHomeResources(undefined, options?.deferConfigSync)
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
    return this.getRuntimeHomePath()
  }

  /** Resolve the launch home without side effects for catalog reads; null means real ~/.codex. */
  resolveHostCodexHomePathForLaunchReadOnly(launchEnv?: NodeJS.ProcessEnv): string | null {
    const selfContainedAccount = this.getSelfContainedManagedHostAccount()
    if (selfContainedAccount) {
      const resolved = this.resolveSelfContainedManagedHome(selfContainedAccount)
      if (resolved.kind === 'owned') {
        return resolved.homePath
      }
      if (resolved.kind === 'indeterminate') {
        // Keep reads under the selected account; an unreadable home cannot imply system default.
        throw new ManagedCodexHomeTemporarilyUnavailableError()
      }
      // Predict launch's route after deselection while leaving the selection untouched.
      return !this.hasCustomCodexHome(launchEnv)
        ? null
        : codexHomePaths.resolveOrcaManagedCodexHomePath()
    }
    // Avoid getRuntimeHomePath(), which creates the mirror directory.
    return this.isHostSystemDefaultRealHomeSelected(launchEnv)
      ? null
      : codexHomePaths.resolveOrcaManagedCodexHomePath()
  }

  async prepareForCodexLaunchAsync(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: ExplicitCodexHomeLaunchOptions
  ): Promise<string | null> {
    if (options?.targetAccountId !== undefined) {
      return this.prepareExplicitHostAsync(options.targetAccountId, target, launchEnv, options)
    }
    if (target?.runtime !== 'wsl') {
      // Codex must start on linked history, so the launched home's pass finishes first; the
      // selection or the setting may change while it runs, so prepare until both held still.
      let prepared: string | null = null
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const account = this.getSelfContainedManagedHostAccount()
        const accountHome = account ? this.getTrustedSelfContainedManagedHomePath(account) : null
        const shared = isCodexHistorySharedAcrossAccounts(this.store.getSettings())
        if (!accountHome || `${accountHome}\0${shared}` === prepared) {
          break
        }
        await this.prepareAccountHistory(accountHome, { forLaunch: true })
        prepared = `${accountHome}\0${shared}`
      }
      this.prepareAllAccountHistoryInBackground()
      this.importCodexHistoryInBackground()
      return this.prepareForCodexLaunch(target, launchEnv, options)
    }
    const wslTarget = this.resolveWslDefaultTarget(target)
    // A passive restore reaches this before its hold (#35813); the probe, drain, sync and bridge
    // below would each start a stopped distro (E9). A user act passes and does them all.
    if (await blockedWslDistroForExec(wslTarget.wslDistro)) {
      return this.getWslCodexHomePathForSelection(wslTarget, { probeHome: false })
    }
    const distro = wslTarget.wslDistro?.trim()
    if (distro && process.platform === 'win32') {
      // Warm the guest-home cache off the main thread, so the sync reads below skip a 5 s wsl.exe.
      await getWslHomeAsync(distro)
    }
    const homePath = this.getWslCodexHomePathForSelection(wslTarget)
    // Drain potentially fresher retired-home credentials before the first direct-home spawn.
    await this.startLegacyWslAuthDrain(wslTarget, { throwOnFailure: true })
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
          normalizeRuntimePathForComparison(this.getRuntimeHomePath()))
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

  private hasCustomCodexHome(launchEnv?: NodeJS.ProcessEnv): boolean {
    return hasCustomCodexHomeOverrideForLaunch(launchEnv)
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
      backfillMarker.markCodexSessionBackfillMarkerNeedsFullScan(
        paths.markerPath,
        newFullScanRequest
      )
    }
    // Persist launch debt so force-quit recovery resumes the bounded walk.
    const markerOwesFullScan = backfillMarker.markCodexSessionBackfillMarkerPending(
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

  private resolveExplicitHostTarget(
    targetAccountId: string | null,
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv
  ): { identity: string; homePath: string } | null {
    if (target?.runtime === 'wsl') {
      throw new Error('Explicit Codex account target is unsupported for WSL launches.')
    }
    if (targetAccountId === null) {
      if (this.hasCustomCodexHome(launchEnv)) {
        throw new Error(
          'Explicit Codex system default target is unsupported with custom CODEX_HOME.'
        )
      }
      return null
    }
    const account =
      targetAccountId && targetAccountId.trim() === targetAccountId
        ? this.store.getSettings().codexManagedAccounts.find((c) => c.id === targetAccountId)
        : undefined
    if (!account || account.managedHomeRuntime === 'wsl' || this.getWslManagedHomePath(account)) {
      throw new Error('Explicit Codex account target is missing or unsupported on this host.')
    }
    const resolved = this.resolveSelfContainedManagedHome(account)
    if (resolved.kind === 'indeterminate') {
      throw new ManagedCodexHomeTemporarilyUnavailableError()
    }
    if (resolved.kind !== 'owned') {
      throw new Error('Explicit Codex account home is unavailable or untrusted.')
    }
    return { identity: codexAccountIdentity(account), homePath: resolved.homePath }
  }

  private syncManagedHomeResources(
    homePath: string | undefined,
    deferConfigSync?: CodexHomeLaunchOptions['deferConfigSync']
  ): void {
    codexHomePaths.syncSystemCodexResourcesIntoManagedHome(homePath)
    const systemHomePath = codexHomePaths.getSystemCodexHomePath()
    if (deferConfigSync) {
      const runtimeHomePath = homePath ?? codexHomePaths.getOrcaManagedCodexHomePath()
      deferConfigSync({ runtimeHomePath, systemHomePath })
    } else {
      syncSystemConfigIntoManagedCodexHome(
        homePath ? { runtimeHomePath: homePath, systemHomePath } : undefined
      )
    }
  }

  private prepareExplicitSystemDefault(): null {
    this.copyMirrorLoginIntoEmptySystemHome()
    this.reconcileLegacySharedHomeForRetainedPanes()
    return null
  }

  private prepareExplicitHost(
    targetId: string | null,
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions
  ): string | null {
    const resolved = this.resolveExplicitHostTarget(targetId, target, launchEnv)
    if (!resolved) {
      return this.prepareExplicitSystemDefault()
    }
    this.syncManagedHomeResources(resolved.homePath, options?.deferConfigSync)
    return resolved.homePath
  }

  private async prepareExplicitHostAsync(
    targetId: string | null,
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions
  ): Promise<string | null> {
    const before = this.resolveExplicitHostTarget(targetId, target, launchEnv)
    if (!before) {
      return this.prepareExplicitSystemDefault()
    }
    const beforePath = normalizeRuntimePathForComparison(before.homePath)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const shared = isCodexHistorySharedAcrossAccounts(this.store.getSettings())
      await this.prepareAccountHistory(before.homePath, { forLaunch: true })
      const after = this.resolveExplicitHostTarget(targetId, target, launchEnv)
      const same =
        after &&
        before.identity === after.identity &&
        beforePath === normalizeRuntimePathForComparison(after.homePath)
      if (!same) {
        throw new Error('Explicit Codex account target changed during preparation.')
      }
      if (isCodexHistorySharedAcrossAccounts(this.store.getSettings()) === shared) {
        this.syncManagedHomeResources(after.homePath, options?.deferConfigSync)
        return after.homePath
      }
    }
    throw new Error('Explicit Codex account history sharing mode changed during preparation.')
  }
}
