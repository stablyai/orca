import { codexLoginFields } from '../credentials/saved-codex-user'
import { replaceCodexAuth } from '../../codex/structured/launch/codex-auth-epoch'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { codexKeyringEntry } from '../credentials/codex-linux-keyring'
import {
  REAUTH_STAGING_DIR_NAME,
  resolveCodexLogin,
  type LoginStore
} from '../credentials/codex-home-auth'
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

type Login = (home: string, store?: LoginStore) => Promise<void>

type CodexAccountRegistrationDependencies = {
  store: Store
  rateLimits: RateLimitService
  runtimeHome: CodexRuntimeHomeService
  readIdentityFromHome: (
    managedHomePath: string,
    expectedAccountId: string
  ) => Promise<ResolvedCodexIdentity>
  selection: CodexAccountSelection
  configMirror: CodexConfigMirror
  managedHomePaths: CodexManagedHomePath
  managedHomes: CodexManagedHomeLifecycle
  login: Login
  onAccountReauthenticated?: (account: {
    accountId: string
    codexHome: string
  }) => Promise<void> | void
}

function removeStagingHome(stagingHomePath: string): Promise<void> {
  return rm(stagingHomePath, {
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
    login: Login = this.dependencies.login
  ): Promise<CodexRateLimitAccountsState> {
    const accountId = randomUUID()
    const managedHome = await this.dependencies.managedHomes.create(accountId, target)
    const { managedHomePath } = managedHome
    try {
      const store = await this.prepareManagedHomeForLogin(managedHomePath, accountId)
      await login(managedHomePath, store)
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
      const store = await this.prepareManagedHomeForLogin(managedHomePath, accountId)
      await this.dependencies.managedHomes.importAuthFromHome(
        sourceHome,
        managedHomePath,
        accountId,
        store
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
    login: Login = this.dependencies.login
  ): Promise<CodexRateLimitAccountsState> {
    const account = this.dependencies.selection.requireAccount(accountId)
    const managedHomePath =
      await this.dependencies.managedHomePaths.ensureForReauthentication(account)
    const accountTarget = getCodexSelectionTargetForAccount(account)
    const selectedAccountId = getSelectedCodexAccountIdForTarget(
      this.dependencies.store.getSettings(),
      accountTarget
    )
    // Capture activation intent before login; background polling can clear selection while OAuth is open.
    const activateAfterLogin =
      options?.activateIfSelectionWasEmpty === true && selectedAccountId === null

    await this.dependencies.configMirror.safeSyncIntoManagedHome(
      managedHomePath,
      undefined,
      account.id
    )
    await this.loginThroughStagingHome(managedHomePath, account.id, login)
    const identity = await this.dependencies.readIdentityFromHome(managedHomePath, account.id)

    const settings = this.dependencies.store.getSettings()
    const now = Date.now()
    const loginFields = codexLoginFields(identity, now)
    const updatedAccounts = settings.codexManagedAccounts.map((entry) =>
      entry.id === accountId ? { ...entry, ...loginFields, updatedAt: now } : entry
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
      try {
        await this.dependencies.onAccountReauthenticated?.({
          accountId: account.id,
          codexHome: managedHomePath
        })
      } catch (error: unknown) {
        console.warn('[codex-accounts] onAccountReauthenticated failed:', error)
      }
      // Reauthentication can change identity, so refresh quota without reusing the old account cache.
      this.startQuotaRefresh(undefined, accountTarget)
    }
    return this.dependencies.selection.snapshot()
  }

  // `codex login` revokes and deletes the home's current auth first, so only a finished login may replace it (#10795).
  private async loginThroughStagingHome(
    managedHomePath: string,
    accountId: string,
    login: Login
  ): Promise<void> {
    const stagingHomePath = join(managedHomePath, REAUTH_STAGING_DIR_NAME)
    const store =
      process.platform === 'linux'
        ? (await resolveCodexLogin(managedHomePath, accountId, 'reauth')).store
        : undefined
    const clearSlot = () =>
      store === 'keyring' ? codexKeyringEntry(stagingHomePath, 'delete') : undefined
    await clearSlot()
    await removeStagingHome(stagingHomePath)
    await mkdir(stagingHomePath, { mode: 0o700 })
    try {
      try {
        // Carry forced-workspace and credential-store settings into the login.
        await copyFile(join(managedHomePath, 'config.toml'), join(stagingHomePath, 'config.toml'))
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          throw error
        }
      }
      await login(stagingHomePath, store)
      await replaceCodexAuth(managedHomePath, () =>
        this.dependencies.managedHomes.importAuthFromHome(
          stagingHomePath,
          managedHomePath,
          accountId,
          store,
          true
        )
      )
    } finally {
      try {
        await Promise.all([removeStagingHome(stagingHomePath), clearSlot()])
      } catch (error) {
        console.warn('[codex-accounts] Failed to remove reauthentication staging home:', error)
      }
    }
  }

  private async prepareManagedHomeForLogin(
    managedHomePath: string,
    accountId: string
  ): Promise<LoginStore | undefined> {
    const canonicalConfig = await this.dependencies.configMirror.seedForLogin(managedHomePath)
    this.dependencies.configMirror.assertOAuthAccountAddAllowed(canonicalConfig)
    await this.dependencies.configMirror.safeSyncIntoManagedHome(
      managedHomePath,
      canonicalConfig,
      accountId
    )
    return process.platform === 'linux'
      ? (await resolveCodexLogin(managedHomePath, accountId, 'fresh')).store
      : undefined
  }

  private async persistCapturedAccount(
    accountId: string,
    managedHome: ManagedCodexHomeLocation
  ): Promise<CodexRateLimitAccountsState> {
    const identity = await this.dependencies.readIdentityFromHome(
      managedHome.managedHomePath,
      accountId
    )
    const now = Date.now()
    const account: CodexManagedAccount = {
      id: accountId,
      ...codexLoginFields(identity, now),
      managedHomePath: managedHome.managedHomePath,
      managedHomeRuntime: managedHome.managedHomeRuntime,
      wslDistro: managedHome.wslDistro,
      wslLinuxHomePath: managedHome.wslLinuxHomePath,
      createdAt: now,
      updatedAt: now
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
      // Other rows may have learned their user while config sync was pending.
      this.dependencies.selection.saveSettings({
        codexManagedAccounts: this.dependencies.store
          .getSettings()
          .codexManagedAccounts.filter((row) => row.id !== accountId),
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
