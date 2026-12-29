import type { CodexAccountSelectionTarget } from '../../shared/agent-accounts/codex/codex-selection-lane'
import type { CodexManagedAccount } from '../../shared/agent-accounts/managed-account-types'
import type { Store } from '../persistence/loading-store/store'
import type { TargetAccount } from '../runtime/agent-session/launch/structured-agent-account-route'
import { LegacyCodexHomeMigration } from './runtime-home/legacy-host/legacy-codex-home-migration'
import {
  prepareNamedCodexLaunchHome,
  type NamedLaunchOptions
} from './runtime-home/routing/named-codex-launch-home'
import {
  createCodexRuntimeHomeParts,
  type CodexRuntimeHomeParts
} from './runtime-home/runtime-home-service-parts'
import type {
  CodexHomeLaunchOptions,
  CodexMirroredHomeStatus,
  CodexRateLimitHomeResolution
} from './runtime-home/runtime-home-service-types'
import { resolveWslDefaultTarget } from './runtime-home/wsl/wsl-codex-home-paths'

/** The Codex home each launch, resume, poll and session scan should use, kept in line with accounts. */
export class CodexRuntimeHomeService {
  private readonly parts: CodexRuntimeHomeParts

  constructor(private readonly store: Store) {
    this.parts = createCodexRuntimeHomeParts(store)
    const { layout, mirrorUpkeep, selectionSync } = this.parts
    mirrorUpkeep.tryRecoverInterruptedAuthWrite()
    const legacyMigration = new LegacyCodexHomeMigration(store, layout)
    legacyMigration.migrateSharedAuth()
    legacyMigration.migrateManagedState()
    legacyMigration.migrateActiveHomePointer()
    selectionSync.startFromSavedSelection()
    selectionSync.trySync()
  }

  /** Prepare the launch home without waiting for background history bridging. */
  prepareForCodexLaunch(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions
  ): Promise<string | null> {
    return this.parts.launch.prepare(target, launchEnv, options)
  }

  prepareForCodexLaunchAsync(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions
  ): Promise<string | null> {
    return this.parts.launch.prepareWithHistory(target, launchEnv, options)
  }

  prepareNamedCodexLaunch(
    target: TargetAccount,
    launchEnv: NodeJS.ProcessEnv | undefined,
    options: NamedLaunchOptions
  ): Promise<string | null> {
    const { selection, layout, historyPasses } = this.parts
    return prepareNamedCodexLaunchHome(target, launchEnv, options, {
      store: this.store,
      resolve: (account) => selection.resolveHomeAsync(account),
      managedAccountsRoot: layout.getManagedAccountsRoot(),
      prepared: (home, shared) => historyPasses.isPreparedForLaunch(home, shared),
      prepareHistory: (home, shared, beforePass) =>
        historyPasses.run(home, shared, { forLaunch: true, beforePass })
    })
  }

  /** True when a pin saved on this host decides the launch's home, not a selection. */
  hasHostAccountPin(target?: CodexAccountSelectionTarget): boolean {
    return this.parts.pins.hasHostAccountPin(target)
  }

  /** Resolve the launch home without side effects for catalog reads; null means real ~/.codex. */
  resolveHostCodexHomePathForLaunchReadOnly(
    launchEnv?: NodeJS.ProcessEnv,
    pinTarget?: CodexAccountSelectionTarget
  ): string | null {
    const pinnedHome = this.parts.pins.resolvePinnedHostHomeReadOnly(pinTarget)
    return pinnedHome !== undefined
      ? pinnedHome
      : this.parts.launchHomes.resolveLaunchHome(launchEnv)
  }

  resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(
    launchEnv?: NodeJS.ProcessEnv,
    pinTarget?: CodexAccountSelectionTarget
  ): string | null | Promise<string | null> {
    const pinnedHome = this.parts.pins.resolvePinnedHostHomeReadOnlyNonBlocking(pinTarget)
    return pinnedHome !== undefined
      ? pinnedHome
      : this.parts.launchHomes.resolveLaunchHomeNonBlocking(launchEnv)
  }

  resolveSelectedHostAccountCodexHomePathForResume(): string | null {
    return this.parts.launchHomes.resolveResumeHome()
  }

  resolveSelectedHostAccountCodexHomePathForResumeAsync(): Promise<string | null> {
    return this.parts.launchHomes.resolveResumeHomeAsync()
  }

  syncForCurrentSelection(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv
  ): void {
    if (target?.runtime === 'wsl') {
      void this.parts.legacyWslDrains.startOnceRunning(resolveWslDefaultTarget(target))
      return
    }
    this.parts.selectionSync.sync(launchEnv)
  }

  syncActiveWslSelectionsBeforeRestart(): Promise<void> {
    return this.parts.legacyWslDrains.drainRunningDistrosBeforeRestart()
  }

  isHostSystemDefaultRealHomeSelected(launchEnv?: NodeJS.ProcessEnv): boolean {
    return this.parts.selection.isSystemDefaultRealHomeSelected(launchEnv)
  }

  reconcileLegacySharedHomeForRetainedPanes(): void {
    this.parts.mirrorUpkeep.reconcileForRetainedPanes()
  }

  /** Fresh credentials from add or reauth invalidate the shared-mirror baseline. */
  clearLastWrittenAuthJson(accountId?: string | null): void {
    this.parts.mirrorUpkeep.forgetLastWrittenLogin(accountId)
  }

  clearSystemDefaultSnapshot(): void {
    this.parts.systemAuthMirror.clearSystemDefaultSnapshot()
  }

  /** `pinnedWslDistro`: the distro a background poll gated, read as launch reads its named target. */
  prepareForRateLimitFetch(
    target?: CodexAccountSelectionTarget,
    pinnedWslDistro?: string
  ): Promise<CodexRateLimitHomeResolution> {
    return this.parts.probeHomes.prepareForRateLimitFetch(target, pinnedWslDistro)
  }

  prepareHostCodexHomeForReadOnlyAppServer(
    homePath: string,
    launchEnv?: NodeJS.ProcessEnv
  ): Promise<boolean> {
    return this.parts.probeHomes.prepareForAppServer(homePath, launchEnv)
  }

  resolveCodexManagedAccountHomeForInactiveFetch(
    account: CodexManagedAccount
  ): Promise<{ kind: 'ready'; homePath: string } | { kind: 'skip' }> {
    return this.parts.hostHomes.resolveInactiveAccountHome(account)
  }

  getMirroredHostHomePathForStatus(): Promise<CodexMirroredHomeStatus> {
    return this.parts.hostHomes.getMirroredHomeForStatus()
  }

  getHostCodexHomePathsForSessionDiscovery(): string[] {
    return this.parts.hostHomes.getSessionDiscoveryHomes()
  }

  getSelectedHostAccountCodexHomePath(): string | null {
    return this.parts.hostHomes.getSelectedAccountHome()
  }

  getRetainedHostCodexHookHomePaths(ptyIds: readonly string[]): string[] {
    return this.parts.hostHomes.getRetainedPaneHookHomes(ptyIds)
  }

  getManagedHostAccountHomesForSessionDiscovery(): string[] {
    return this.parts.selection.getTrustedHostHomes()
  }

  /** Links this home's history into ~/.codex (fresh private folders when sharing is off). */
  prepareAccountHistory(accountHome: string, options?: { forLaunch?: boolean }): Promise<void> {
    return this.parts.history.prepare(accountHome, options)
  }

  whenRunningAccountHistoryPassEnds(accountHome: string): Promise<void> {
    return this.parts.historyPasses.whenRunningPassEnds(accountHome)
  }

  prepareAccountHistoryForPinnedHome(home: string): Promise<void> {
    return this.parts.history.prepareForPinnedHome(home)
  }

  /** Copies conversations from the import folder setting into ~/.codex; only while sharing is on. */
  importCodexHistoryInBackground(options?: { settingChanged?: boolean }): void {
    this.parts.history.importInBackground(options)
  }

  beginHostSystemDefaultSessionMigrationLaunch(
    codexHomePath: string | null,
    options?: { reattached?: boolean; launchEnv?: NodeJS.ProcessEnv }
  ): boolean | null {
    return this.parts.sessionMigration.beginLaunch(codexHomePath, options)
  }

  isHostSystemDefaultSessionMigrationEligible(): boolean {
    return this.parts.sessionMigration.isEligible()
  }

  prepareHostSystemDefaultSessionMigrationPass(
    fullScanRequired?: boolean,
    newFullScanRequest?: boolean
  ): boolean {
    return this.parts.sessionMigration.preparePass(fullScanRequired, newFullScanRequest)
  }

  finishHostSystemDefaultSessionMigrationPass(): void {
    this.parts.sessionMigration.finishPass()
  }
}
