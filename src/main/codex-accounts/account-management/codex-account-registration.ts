import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  WINDOWS_RM_MAX_RETRIES,
  WINDOWS_RM_RETRY_DELAY_MS
} from '../../../shared/file-write/windows-transient-lock-removal'
import type {
  CodexManagedAccount,
  CodexRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexRuntimeHomeService } from '../runtime-home-service'
import type { CodexAuthIdentity as ResolvedCodexIdentity } from '../credentials/codex-auth-identity'
import type {
  CodexAccountAddTarget,
  CodexAccountReauthenticateOptions,
  ManagedCodexHomeLocation
} from './codex-account-service-types'
import type { CodexAccountSelection } from './codex-account-selection'
import type { CodexConfigMirror } from '../managed-homes/codex-config-mirror'
import type { CodexManagedHomeLifecycle } from '../managed-homes/codex-managed-home-lifecycle'
import type { CodexManagedHomePath } from '../managed-homes/codex-managed-home-path'
import {
  getCodexSelectionTargetForAccount,
  getSelectedCodexAccountIdForTarget,
  normalizeCodexRuntimeSelection,
  setSelectedCodexAccountIdForTarget
} from './runtime-selection'
import type { CodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'
import { hostSystemDefaultUsageId } from '../../../shared/agent-accounts/host-system-default-usage'

type CodexAccountRegistrationDependencies = {
  store: Pick<Store, 'getSettings'>
  rateLimits: {
    refreshForCodexAccountChange: (
      ...args: Parameters<RateLimitService['refreshForCodexAccountChange']>
    ) => Promise<unknown>
  }
  runtimeHome: Pick<CodexRuntimeHomeService, 'clearLastWrittenAuthJson' | 'syncForCurrentSelection'>
  readIdentityFromHome: (
    managedHomePath: string,
    expectedAccountId: string
  ) => Promise<ResolvedCodexIdentity>
  selection: Pick<CodexAccountSelection, 'requireAccount' | 'saveSettings' | 'snapshot'>
  configMirror: Pick<
    CodexConfigMirror,
    | 'readForManagedHome'
    | 'assertOAuthAccountAddAllowed'
    | 'safeSyncIntoManagedHome'
    | 'safeSyncToManagedHomes'
  >
  managedHomePaths: CodexManagedHomePath
  managedHomes: Pick<
    CodexManagedHomeLifecycle,
    'create' | 'importAuthFromHome' | 'removeUnlessUnproven'
  >
  login: (managedHomePath: string) => Promise<void>
}

const REAUTH_STAGING_DIR_NAME = '.orca-reauth-login'

function removeStagingHome(stagingHomePath: string): void {
  rmSync(stagingHomePath, {
    recursive: true,
    force: true,
    maxRetries: WINDOWS_RM_MAX_RETRIES,
    retryDelay: WINDOWS_RM_RETRY_DELAY_MS
  })
}

export class CodexAccountRegistration {
  constructor(private readonly dependencies: CodexAccountRegistrationDependencies) {}

  async add(
    target?: CodexAccountAddTarget,
    login: (managedHomePath: string) => Promise<void> = this.dependencies.login
  ): Promise<CodexRateLimitAccountsState> {
    const accountId = randomUUID()
    const managedHome = await this.dependencies.managedHomes.create(accountId, target)
    const { managedHomePath } = managedHome
    try {
      await this.prepareManagedHomeForLogin(managedHomePath, accountId)
      await login(managedHomePath)
      return await this.persistCapturedAccount(accountId, managedHome)
    } catch (error) {
      await this.dependencies.managedHomes.removeUnlessUnproven(error, managedHomePath, accountId)
      throw error
    }
  }

  async addFromHome(
    sourceHome: string,
    target?: CodexAccountAddTarget
  ): Promise<CodexRateLimitAccountsState> {
    const accountId = randomUUID()
    const managedHome = await this.dependencies.managedHomes.create(accountId, target)
    const { managedHomePath } = managedHome
    try {
      await this.prepareManagedHomeForLogin(managedHomePath, accountId)
      await this.dependencies.managedHomes.importAuthFromHome(
        sourceHome,
        managedHomePath,
        accountId
      )
      return await this.persistCapturedAccount(accountId, managedHome)
    } catch (error) {
      await this.dependencies.managedHomes.removeUnlessUnproven(error, managedHomePath, accountId)
      throw error
    }
  }

  async reauthenticate(
    accountId: string,
    options?: CodexAccountReauthenticateOptions,
    login: (managedHomePath: string) => Promise<void> = this.dependencies.login
  ): Promise<CodexRateLimitAccountsState> {
    const account = this.dependencies.selection.requireAccount(accountId)
    const { managedHomePath, createdHome } =
      await this.dependencies.managedHomePaths.ensureForReauthentication(account)
    const accountTarget = getCodexSelectionTargetForAccount(account)
    const selectedAccountId = getSelectedCodexAccountIdForTarget(
      this.dependencies.store.getSettings(),
      accountTarget
    )
    // Capture activation intent before login; background polling can clear selection while OAuth is open.
    const activateAfterLogin =
      options?.activateIfSelectionWasEmpty === true && selectedAccountId === null

    let identity: ResolvedCodexIdentity
    try {
      await this.dependencies.configMirror.safeSyncIntoManagedHome(
        managedHomePath,
        undefined,
        account.id
      )
      await this.loginThroughStagingHome(managedHomePath, account.id, login)
      identity = await this.dependencies.readIdentityFromHome(managedHomePath, account.id)
      if (!identity.email) {
        throw new Error('Codex login completed, but Orca could not resolve the account email.')
      }
    } catch (error) {
      if (createdHome) {
        await this.dependencies.managedHomePaths.cleanupCreatedHostHome(createdHome)
      }
      throw error
    }

    const settings = this.dependencies.store.getSettings()
    const now = Date.now()
    const updatedAccounts = settings.codexManagedAccounts.map((entry) =>
      entry.id === accountId
        ? {
            ...entry,
            managedHomePath,
            email: identity.email!,
            providerAccountId: identity.providerAccountId,
            workspaceLabel: identity.workspaceLabel,
            workspaceAccountId: identity.workspaceAccountId,
            updatedAt: now,
            lastAuthenticatedAt: now
          }
        : entry
    )
    const activeSelection = setSelectedCodexAccountIdForTarget(
      normalizeCodexRuntimeSelection(settings),
      activateAfterLogin ? accountId : selectedAccountId,
      accountTarget
    )

    // Restore this runtime's selection while retaining current validation of other runtimes.
    this.dependencies.selection.saveSettings({
      codexManagedAccounts: updatedAccounts,
      activeCodexManagedAccountId: activeSelection.host,
      activeCodexManagedAccountIdsByRuntime: activeSelection
    })
    try {
      await this.dependencies.configMirror.safeSyncToManagedHomes()
      this.dependencies.runtimeHome.clearLastWrittenAuthJson(accountId)
      this.dependencies.runtimeHome.syncForCurrentSelection(accountTarget)
    } finally {
      // Reauthentication can change identity, so refresh quota without reusing the old account cache.
      this.startQuotaRefresh(undefined, accountTarget)
    }
    return this.dependencies.selection.snapshot()
  }

  // `codex login` revokes and deletes the home's current auth first, so only a finished login may replace it (#10795).
  private async loginThroughStagingHome(
    managedHomePath: string,
    accountId: string,
    login: (managedHomePath: string) => Promise<void>
  ): Promise<void> {
    const stagingHomePath = join(managedHomePath, REAUTH_STAGING_DIR_NAME)
    removeStagingHome(stagingHomePath)
    mkdirSync(stagingHomePath, { recursive: true })
    try {
      // Carry forced-workspace and credential-store settings into the login.
      copyFileSync(join(managedHomePath, 'config.toml'), join(stagingHomePath, 'config.toml'))
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
    try {
      await login(stagingHomePath)
      await this.dependencies.managedHomes.importAuthFromHome(
        stagingHomePath,
        managedHomePath,
        accountId
      )
    } finally {
      try {
        removeStagingHome(stagingHomePath)
      } catch (error) {
        console.warn('[codex-accounts] Failed to remove reauthentication staging home:', error)
      }
    }
  }

  private async prepareManagedHomeForLogin(
    managedHomePath: string,
    accountId: string
  ): Promise<void> {
    const canonicalConfig = await this.dependencies.configMirror.readForManagedHome(managedHomePath)
    this.dependencies.configMirror.assertOAuthAccountAddAllowed(canonicalConfig)
    await this.dependencies.configMirror.safeSyncIntoManagedHome(
      managedHomePath,
      canonicalConfig,
      accountId
    )
  }

  private async persistCapturedAccount(
    accountId: string,
    managedHome: ManagedCodexHomeLocation
  ): Promise<CodexRateLimitAccountsState> {
    const identity = await this.dependencies.readIdentityFromHome(
      managedHome.managedHomePath,
      accountId
    )
    if (!identity.email) {
      throw new Error('Codex login completed, but Orca could not resolve the account email.')
    }
    const now = Date.now()
    const account: CodexManagedAccount = {
      id: accountId,
      email: identity.email,
      managedHomePath: managedHome.managedHomePath,
      managedHomeRuntime: managedHome.managedHomeRuntime,
      wslDistro: managedHome.wslDistro,
      wslLinuxHomePath: managedHome.wslLinuxHomePath,
      providerAccountId: identity.providerAccountId,
      workspaceLabel: identity.workspaceLabel,
      workspaceAccountId: identity.workspaceAccountId,
      createdAt: now,
      updatedAt: now,
      lastAuthenticatedAt: now
    }

    const settings = this.dependencies.store.getSettings()
    const selection = normalizeCodexRuntimeSelection(settings)
    const targetSelection = getCodexSelectionTargetForAccount(account)
    this.dependencies.selection.saveSettings({
      codexManagedAccounts: [...settings.codexManagedAccounts, account],
      activeCodexManagedAccountId: targetSelection.runtime === 'host' ? account.id : selection.host,
      activeCodexManagedAccountIdsByRuntime: setSelectedCodexAccountIdForTarget(
        selection,
        account.id,
        targetSelection
      )
    })
    try {
      await this.dependencies.configMirror.safeSyncToManagedHomes()
      this.dependencies.runtimeHome.clearLastWrittenAuthJson(account.id)
      this.dependencies.runtimeHome.syncForCurrentSelection(targetSelection)
    } catch (error) {
      // Restore settings before caller cleanup removes the failed account's home.
      this.dependencies.selection.saveSettings({
        codexManagedAccounts: settings.codexManagedAccounts,
        activeCodexManagedAccountId: settings.activeCodexManagedAccountId,
        activeCodexManagedAccountIdsByRuntime: settings.activeCodexManagedAccountIdsByRuntime
      })
      // Restore runtime auth to match the reverted persisted selection.
      try {
        this.dependencies.runtimeHome.syncForCurrentSelection(targetSelection)
      } catch (rollbackError) {
        console.warn(
          '[codex-accounts] Failed to restore runtime home during rollback:',
          rollbackError
        )
      }
      throw error
    }

    const outgoingAccountId = getSelectedCodexAccountIdForTarget(settings, targetSelection)
    // Cache outgoing usage without delaying the already-persisted account addition.
    this.startQuotaRefresh(
      outgoingAccountId ?? hostSystemDefaultUsageId('codex', targetSelection),
      targetSelection
    )
    return this.dependencies.selection.snapshot()
  }

  private startQuotaRefresh(
    outgoingAccountId: string | null | undefined,
    target: CodexAccountSelectionTarget | undefined
  ): void {
    // Slow quota probes must not delay or fail an already-persisted account change.
    void this.dependencies.rateLimits
      .refreshForCodexAccountChange(outgoingAccountId, target)
      .catch((error) => {
        console.error('[codex-accounts] Quota refresh after account change failed:', error)
      })
  }
}
