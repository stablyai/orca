import { bindCodexUser, codexLoginFields, savedCodexUser } from '../credentials/saved-codex-user'
import { isDeepStrictEqual } from 'node:util'
import type {
  CodexManagedAccount,
  CodexRateLimitAccountsState,
  CodexSystemDefaultIdentity
} from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { defaultProviderAccountOrder } from '#shared/agent-accounts/provider-account-order'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexRuntimeHomeService } from '../runtime-home-service'
import type { CodexConfigMirror } from '../managed-homes/codex-config-mirror'
import type { CodexAuthIdentity as ResolvedCodexIdentity } from '../credentials/codex-auth-identity'
import { codexAuthIdentityContradictsAccount } from '../credentials/codex-auth-identity'
import {
  hasStoredCodexSubscription,
  matchesNamedCodexIdentity
} from '../credentials/managed-codex-auth-readiness'
import type { CodexAccountServiceLifecycle } from './codex-account-service-types'
import { toCodexManagedAccountSummary } from './codex-account-service-types'
import {
  normalizeManagedAccountDisplayName,
  withManagedAccountDisplayName
} from '../../../shared/agent-accounts/managed-account-display-names'
import {
  getCodexSelectionTargetForAccount,
  getSelectedCodexAccountIdForTarget,
  normalizeCodexRuntimeSelection,
  pruneInvalidCodexRuntimeSelection,
  removeCodexAccountIdFromSelection,
  setSelectedCodexAccountIdForTarget
} from './runtime-selection'
import {
  normalizeCodexAccountSelectionTarget,
  type CodexAccountSelectionTarget
} from '../../../shared/agent-accounts/codex/codex-selection-lane'
import { hostSystemDefaultUsageId } from '../../../shared/agent-accounts/host-system-default-usage'

type CodexAccountSelectionDependencies = {
  store: Store
  rateLimits: RateLimitService
  runtimeHome: CodexRuntimeHomeService
  configMirror: CodexConfigMirror
  lifecycle: CodexAccountServiceLifecycle
  resolveSystemDefault: () => Promise<CodexSystemDefaultIdentity | undefined>
  /** Host homes only: `list` reads them synchronously, and never a WSL home. */
  readIdentityFromHostHome: (
    managedHomePath: string,
    expectedAccountId: string,
    validate?: (auth: string) => boolean
  ) => ResolvedCodexIdentity
  removeManagedHome: (candidatePath: string, expectedAccountId: string) => Promise<void>
  discardResetAttempts: (accountId: string) => Promise<void>
  /** Called once a select, or a remove that changes selection, takes effect for new launches. */
  selectionApplied?: (outcome: 'moved' | 'unchanged') => void
}

export class CodexAccountSelection {
  constructor(private readonly dependencies: CodexAccountSelectionDependencies) {}

  async list(): Promise<CodexRateLimitAccountsState> {
    this.normalizeActiveSelection()
    this.adoptManagedHomeIdentities()
    return this.snapshot()
  }

  async snapshot(): Promise<CodexRateLimitAccountsState> {
    const settings = this.dependencies.store.getSettings()
    const selection = normalizeCodexRuntimeSelection(settings)
    return {
      accounts: defaultProviderAccountOrder(
        settings.codexManagedAccounts.map((account) =>
          toCodexManagedAccountSummary(account, settings.managedAccountDisplayNames)
        )
      ),
      activeAccountId: selection.host,
      activeAccountIdsByRuntime: { host: selection.host, wsl: selection.wsl },
      systemDefault: await this.dependencies.resolveSystemDefault()
    }
  }

  requireAccount(accountId: string): CodexManagedAccount {
    const account = this.dependencies.store
      .getSettings()
      .codexManagedAccounts.find((entry) => entry.id === accountId)
    if (!account) {
      throw new Error('That Codex rate limit account no longer exists.')
    }
    return account
  }

  async remove(accountId: string): Promise<CodexRateLimitAccountsState> {
    const account = this.requireAccount(accountId)
    let settings!: GlobalSettings
    // Saved before the home is deleted, so a stop cannot bring back a row without its login.
    await this.dependencies.store.updateSettingsAndFlush(
      {},
      {
        notifyListeners: true,
        deriveUpdates: (current) => {
          settings = current
          const { codexManagedAccounts, managedAccountDisplayNames: display } = current
          const next = removeCodexAccountIdFromSelection(
            normalizeCodexRuntimeSelection(current),
            accountId
          )
          const names = withManagedAccountDisplayName(display, 'codex', accountId, null)
          return {
            activeCodexManagedAccountId:
              current.activeCodexManagedAccountId === accountId ? null : next.host,
            activeCodexManagedAccountIdsByRuntime: next,
            codexManagedAccounts: codexManagedAccounts.filter((entry) => entry.id !== accountId),
            ...(names ? { managedAccountDisplayNames: names } : {})
          }
        }
      }
    )
    this.dependencies.rateLimits.deleteAccountReadings?.('codex', accountId)
    this.dependencies.runtimeHome.syncForCurrentSelection()
    // Why: refresh blanks active usage bars, so run it only if a lane's selection changed (#24942).
    const nextSelection = normalizeCodexRuntimeSelection(this.dependencies.store.getSettings())
    const selectionChanged = !isDeepStrictEqual(
      normalizeCodexRuntimeSelection(settings),
      nextSelection
    )
    if (account.managedHomeRuntime === 'host' && nextSelection.host === null) {
      this.dependencies.lifecycle.onHostSystemDefaultSelected?.()
    }
    this.dependencies.selectionApplied?.(selectionChanged ? 'moved' : 'unchanged')

    await this.dependencies.removeManagedHome(account.managedHomePath, account.id)
    this.dependencies.rateLimits.evictInactiveCodexCache(accountId)
    this.dependencies.rateLimits.deleteAccountReadings?.('codex', accountId)
    try {
      await this.dependencies.discardResetAttempts(accountId)
    } catch (error) {
      // Removal already succeeded; retain the ledger's safety guards if cleanup fails.
      console.warn('[codex-accounts] Removed account, but credit ledger cleanup failed:', error)
    }
    if (selectionChanged) {
      const accountTarget = getCodexSelectionTargetForAccount(account)
      this.startQuotaRefresh(
        getSelectedCodexAccountIdForTarget(settings, accountTarget) === accountId
          ? accountId
          : undefined,
        accountTarget
      )
    }
    return this.snapshot()
  }

  /** Names only; the account's record, home and selection stay untouched. */
  async rename(
    accountId: string,
    displayName: string | null
  ): Promise<CodexRateLimitAccountsState> {
    this.requireAccount(accountId)
    const names = withManagedAccountDisplayName(
      this.dependencies.store.getSettings().managedAccountDisplayNames,
      'codex',
      accountId,
      normalizeManagedAccountDisplayName(displayName)
    )
    if (names) {
      this.saveSettings({ managedAccountDisplayNames: names })
    }
    return this.snapshot()
  }

  async select(
    accountId: string | null,
    target?: CodexAccountSelectionTarget,
    beforeCommit?: () => void
  ): Promise<CodexRateLimitAccountsState> {
    let effectiveTarget = target
    if (accountId !== null) {
      const account = this.requireAccount(accountId)
      const accountTarget = getCodexSelectionTargetForAccount(account)
      const requestedTarget = normalizeCodexAccountSelectionTarget(target ?? accountTarget)
      const normalizedAccountTarget = normalizeCodexAccountSelectionTarget(accountTarget)
      if (
        requestedTarget.runtime !== normalizedAccountTarget.runtime ||
        (requestedTarget.wslDistro !== null &&
          requestedTarget.wslDistro?.toLowerCase() !==
            normalizedAccountTarget.wslDistro?.toLowerCase())
      ) {
        throw new Error('That Codex account belongs to a different runtime.')
      }
      if (beforeCommit) {
        const identity = this.dependencies.readIdentityFromHostHome(
          account.managedHomePath,
          account.id,
          hasStoredCodexSubscription
        )
        const matches = account.providerAccountId
          ? identity.providerAccountId === account.providerAccountId
          : identity.email?.toLowerCase() === account.email.toLowerCase()
        if (!matches) {
          throw new Error('The selected Codex account no longer has a subscription sign-in.')
        }
      }
      effectiveTarget = accountTarget
    }

    beforeCommit?.()
    const previousSettings = this.dependencies.store.getSettings()
    const outgoingAccountId = getSelectedCodexAccountIdForTarget(previousSettings, effectiveTarget)
    const nextSelection = setSelectedCodexAccountIdForTarget(
      normalizeCodexRuntimeSelection(previousSettings),
      accountId,
      effectiveTarget,
      beforeCommit ? 'automatic' : 'person'
    )
    const patch = {
      activeCodexManagedAccountId:
        effectiveTarget?.runtime === 'wsl' ? nextSelection.host : accountId,
      activeCodexManagedAccountIdsByRuntime: nextSelection
    }
    this.saveSettings(patch)
    try {
      await this.dependencies.configMirror.safeSyncToManagedHomes()
      this.dependencies.runtimeHome.syncForCurrentSelection(effectiveTarget)
      if (
        accountId === null &&
        normalizeCodexAccountSelectionTarget(effectiveTarget).runtime === 'host'
      ) {
        this.dependencies.lifecycle.onHostSystemDefaultSelected?.()
      }
      this.dependencies.selectionApplied?.('moved')
    } finally {
      // The saved selection stands even if sync throws; its usage must not stay the old account's.
      // Keep System default's last reading on its row, as an outgoing saved account's is kept.
      this.startQuotaRefresh(
        outgoingAccountId ?? hostSystemDefaultUsageId('codex', effectiveTarget),
        effectiveTarget,
        beforeCommit ? { skipFetch: true } : undefined
      )
    }
    return this.snapshot()
  }

  // Notify every window of changes made by the CLI, paired clients, or other windows.
  saveSettings(patch: Partial<GlobalSettings>): void {
    this.dependencies.store.updateSettings(patch, { notifyListeners: true })
  }

  // A `codex login` run inside a managed home swaps its account; label the row with what actually runs (#22284).
  private adoptManagedHomeIdentities(): void {
    const settings = this.dependencies.store.getSettings()
    let learnedUserId = false
    let labelChanged = false
    const accounts = settings.codexManagedAccounts.map((account) => {
      // WSL homes are read over UNC, which can block when the distro is stopped.
      if (account.managedHomeRuntime === 'wsl' || parseWslUncPath(account.managedHomePath)) {
        return account
      }
      let identity: ResolvedCodexIdentity
      try {
        identity = this.dependencies.readIdentityFromHostHome(account.managedHomePath, account.id)
      } catch {
        return account
      }
      if (
        !savedCodexUser(account) &&
        account.signedOutAt === undefined &&
        identity.chatgptUserId &&
        matchesNamedCodexIdentity(identity, account)
      ) {
        const chatgptUser = bindCodexUser(account, identity.chatgptUserId)
        if (chatgptUser) {
          learnedUserId = true
          return { ...account, chatgptUser }
        }
      }
      if (!identity.email || !codexAuthIdentityContradictsAccount(identity, account)) {
        return account
      }
      console.warn(
        '[codex-accounts] Managed home holds a different Codex login; updating its label'
      )
      labelChanged = true
      return {
        ...account,
        ...codexLoginFields(identity, account.lastAuthenticatedAt),
        updatedAt: Date.now()
      }
    })
    if (labelChanged || learnedUserId) {
      this.dependencies.store.updateSettings(
        { codexManagedAccounts: accounts },
        { notifyListeners: labelChanged }
      )
    }
  }

  private normalizeActiveSelection(): void {
    const settings = this.dependencies.store.getSettings()
    const selection = normalizeCodexRuntimeSelection(settings)
    const nextSelection = pruneInvalidCodexRuntimeSelection(
      selection,
      settings.codexManagedAccounts
    )
    if (isDeepStrictEqual(selection, nextSelection)) {
      return
    }
    this.dependencies.store.updateSettings({
      activeCodexManagedAccountId: nextSelection.host,
      activeCodexManagedAccountIdsByRuntime: nextSelection
    })
    if (selection.host !== null && nextSelection.host === null) {
      this.dependencies.lifecycle.onHostSystemDefaultSelected?.()
    }
    this.dependencies.selectionApplied?.('moved')
  }

  private startQuotaRefresh(
    outgoingAccountId: string | null | undefined,
    target: CodexAccountSelectionTarget | undefined,
    options?: { skipFetch?: boolean }
  ): void {
    void this.dependencies.rateLimits
      .refreshForCodexAccountChange(outgoingAccountId, target, options)
      .catch((error) => {
        console.error('[codex-accounts] Quota refresh after account change failed:', error)
      })
  }
}
