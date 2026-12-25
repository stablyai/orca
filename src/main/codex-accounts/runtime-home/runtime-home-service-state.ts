import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { WslSlowStartWait } from '../../wsl/execution/wsl-slow-start-wait'
import type { Store } from '../../persistence/loading-store/store'
import { CodexCredentialAbsenceGrace } from '../credentials/codex-credential-absence-grace'
import { SharedCodexHomeLayout } from './shared-codex-home-layout'
import { SharedRuntimeAuthFile } from './credentials/shared-runtime-auth-file'
import { SharedRuntimeAuthProvenance } from './credentials/shared-runtime-auth-provenance'
import { SystemDefaultAuthMirror } from './credentials/system-default-auth-mirror'
import type {
  CodexHomeLaunchOptions,
  CodexMirroredHomeStatus,
  CodexRateLimitHomeResolution,
  CodexSelfContainedManagedHomeResolution
} from './runtime-home-service-types'
import type { CodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'
import type { CodexHomeLogin } from '../legacy-wsl-auth-drain/older-codex-login'
import type { LegacyWslRuntimeAuthDestination } from '../legacy-wsl-auth-drain/legacy-wsl-runtime-auth-drain'

export abstract class CodexRuntimeHomeState {
  // Mirror baseline owner; null means system default.
  protected lastSyncedAccountId: string | null = null
  protected readonly homeLayout = new SharedCodexHomeLayout()
  protected readonly runtimeAuthProvenance = new SharedRuntimeAuthProvenance(this.homeLayout)
  protected readonly runtimeAuth = new SharedRuntimeAuthFile(
    this.homeLayout,
    this.runtimeAuthProvenance
  )
  protected readonly systemAuthMirror = new SystemDefaultAuthMirror(
    this.homeLayout,
    this.runtimeAuthProvenance,
    this.runtimeAuth
  )
  // Deselecting a self-contained account must not adopt stale shared-mirror credentials.
  protected lastHostAccountUsedSelfContainedHome = false
  protected sharedAuthRefreshBlockedByManagedTransition = false
  protected readonly credentialAbsenceGrace = new CodexCredentialAbsenceGrace()
  protected hostSystemDefaultSessionMigrationPending = false
  protected pendingHostSystemDefaultSessionMigrationNeedsFullScan = false
  protected pendingHostSystemDefaultSessionMigrationTarget: string | null = null

  protected constructor(protected readonly store: Store) {}

  protected abstract initializeLastSyncedState(): void
  abstract prepareForCodexLaunch(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions
  ): Promise<string | null>
  abstract prepareForCodexLaunchAsync(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions
  ): Promise<string | null>
  abstract beginHostSystemDefaultSessionMigrationLaunch(
    codexHomePath: string | null,
    options?: { reattached?: boolean; launchEnv?: NodeJS.ProcessEnv }
  ): boolean | null
  abstract isHostSystemDefaultSessionMigrationEligible(): boolean
  abstract prepareHostSystemDefaultSessionMigrationPass(
    fullScanRequired?: boolean,
    newFullScanRequest?: boolean
  ): boolean
  abstract finishHostSystemDefaultSessionMigrationPass(): void

  protected abstract getSelfContainedManagedHostAccount(): CodexManagedAccount | null
  protected abstract getManagedAccountHomesForSessionDiscovery(): string[]
  protected abstract getManagedHostAccountHomesForSessionDiscovery(): string[]
  protected abstract prepareSelfContainedManagedHomeForLaunch(
    account: CodexManagedAccount,
    unavailableManagedHomePath?: string
  ): Promise<string | null>
  protected abstract syncSelfContainedManagedSelection(account: CodexManagedAccount): void
  protected abstract resolveSelfContainedManagedHome(
    account: CodexManagedAccount
  ): CodexSelfContainedManagedHomeResolution
  protected abstract resolveSelfContainedManagedHomeAsync(
    account: CodexManagedAccount
  ): Promise<CodexSelfContainedManagedHomeResolution>
  protected abstract getTrustedSelfContainedManagedHomePath(
    account: CodexManagedAccount
  ): string | null
  protected abstract clearSelfContainedManagedSelection(
    account: CodexManagedAccount,
    reason?: string
  ): void
  protected abstract invalidateBackfillAfterManagedSystemDefaultLaunch(
    launchEnv?: NodeJS.ProcessEnv
  ): boolean | null
  protected abstract prepareWslAccountHistory(
    target: CodexAccountSelectionTarget,
    runtimeHomePath: string | null
  ): Promise<void>

  abstract getHostCodexHomePathsForSessionDiscovery(): string[]
  abstract getSelectedHostAccountCodexHomePath(): string | null
  abstract resolveSelectedHostAccountCodexHomePathForResume(): string | null
  abstract resolveCodexManagedAccountHomeForInactiveFetch(
    account: CodexManagedAccount
  ): Promise<{ kind: 'ready'; homePath: string } | { kind: 'skip' }>
  abstract getRetainedHostCodexHookHomePaths(ptyIds: readonly string[]): string[]
  abstract isHostSystemDefaultRealHomeSelected(launchEnv?: NodeJS.ProcessEnv): boolean
  abstract reconcileLegacySharedHomeForRetainedPanes(): void
  abstract syncActiveWslSelectionsBeforeRestart(): Promise<void>

  protected abstract getWslSystemCodexHomePath(
    target: CodexAccountSelectionTarget,
    options?: { probeHome?: boolean }
  ): string | null
  protected abstract syncWslConfigAndGlobalInstructionsForLaunch(
    target: CodexAccountSelectionTarget,
    runtimeHomePath: string | null
  ): Promise<void>
  /** `pinnedWslDistro`: the distro a background poll gated, read as launch reads its named target. */
  abstract prepareForRateLimitFetch(
    target?: CodexAccountSelectionTarget,
    pinnedWslDistro?: string
  ): Promise<CodexRateLimitHomeResolution>
  abstract syncForCurrentSelection(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv
  ): void
  abstract clearLastWrittenAuthJson(accountId?: string | null): void

  protected abstract safeSyncForCurrentSelection(): void
  protected abstract safeRecoverInterruptedRuntimeAuthOperation(): void
  protected abstract getActiveAccount(
    accounts: CodexManagedAccount[],
    activeAccountId: string | null
  ): CodexManagedAccount | null
  protected abstract getPreparedWslRateLimitHome(
    target: CodexAccountSelectionTarget,
    pinnedWslDistro?: string
  ): CodexRateLimitHomeResolution
  protected abstract getWslCodexHomePathForSelection(
    target: CodexAccountSelectionTarget
  ): string | null
  protected abstract getWslLaunchCodexHomePath(
    account: CodexManagedAccount,
    targetDistro: string | undefined
  ): string | null
  protected abstract startLegacyWslAuthDrain(
    target: CodexAccountSelectionTarget,
    options?: { throwOnFailure?: boolean; slowWslStartPaneKey?: string }
  ): Promise<void>
  protected abstract resolveLegacyWslAuthDestination(
    distro: string,
    runtimeAuthContents: string,
    slowStart: WslSlowStartWait | undefined,
    homeLogins: CodexHomeLogin[]
  ): Promise<LegacyWslRuntimeAuthDestination | null>
  protected abstract joinWslPath(basePath: string, ...segments: string[]): string
  protected abstract resolveWslDefaultTarget(
    target: CodexAccountSelectionTarget
  ): CodexAccountSelectionTarget

  abstract getMirroredHostHomePathForStatus(): Promise<CodexMirroredHomeStatus>

  protected abstract syncLegacySharedSystemDefaultAuthForRetainedPanes(): void
  abstract clearSystemDefaultSnapshot(): void
}
