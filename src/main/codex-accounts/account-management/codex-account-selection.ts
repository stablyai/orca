import { isDeepStrictEqual } from 'node:util'
import type {
  CodexExpiringResetStatus,
  CodexManagedAccount,
  CodexRateLimitAccountsState,
  CodexSystemDefaultIdentity
} from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexRuntimeHomeService } from '../runtime-home-service'
import type { CodexConfigMirror } from '../managed-homes/codex-config-mirror'
import type { CodexAuthIdentity as ResolvedCodexIdentity } from '../credentials/codex-auth-identity'
import { codexAuthIdentityContradictsAccount } from '../credentials/codex-auth-identity'
import { hasStoredCodexSubscription } from '../credentials/managed-codex-auth-readiness'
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
  resolveSystemDefault: () => Promise<CodexSystemDefaultIdentity>
  /** Host homes only: `list` reads them synchronously, and never a WSL home. */
  readIdentityFromHostHome: (
    managedHomePath: string,
    expectedAccountId: string,
    validate?: (auth: string) => boolean
  ) => ResolvedCodexIdentity
  removeManagedHome: (candidatePath: string, expectedAccountId: string) => Promise<void>
  discardResetAttempts: (accountId: string) => Promise<void>
}

export class CodexAccountSelection {
  private readonly changeListeners = new Set<() => void>()
  private readonly expiringResetStatuses = new Map<
    string,
    { revision: number; status: CodexExpiringResetStatus }
  >()

  constructor(private readonly dependencies: CodexAccountSelectionDependencies) {}

  async list(): Promise<CodexRateLimitAccountsState> {
    this.normalizeActiveSelection()
    this.adoptManagedHomeIdentities()
    return this.snapshot()
  }

  async snapshot(): Promise<CodexRateLimitAccountsState> {
    const settings = this.dependencies.store.getSettings()
    return {
      accounts: settings.codexManagedAccounts
        .map((account) => {
          const summary = toCodexManagedAccountSummary(account, settings.managedAccountDisplayNames)
          const result = this.expiringResetStatuses.get(account.id)
          return result?.revision === account.updatedAt
            ? { ...summary, expiringResetStatus: result.status }
            : summary
        })
        .sort((a, b) => b.updatedAt - a.updatedAt),
      activeAccountId: normalizeCodexRuntimeSelection(settings).host,
      activeAccountIdsByRuntime: normalizeCodexRuntimeSelection(settings),
      systemDefault: await this.dependencies.resolveSystemDefault()
    }
  }

  setAutoUseExpiringReset(
    accountId: string,
    enabled: boolean
  ): Promise<CodexRateLimitAccountsState> {
    const account = this.requireAccount(accountId)
    if ((account.autoUseExpiringReset === true) !== enabled) {
      const { store } = this.dependencies
      const { codexManagedAccounts } = store.getSettings()
      this.saveSettings({
        codexManagedAccounts: codexManagedAccounts.map((candidate) =>
          candidate.id === accountId ? { ...candidate, autoUseExpiringReset: enabled } : candidate
        )
      })
      this.expiringResetStatuses.delete(accountId)
      this.publishAccountDetails()
    }
    return this.snapshot()
  }

  recordExpiringResetStatus(account: CodexManagedAccount, status: CodexExpiringResetStatus): void {
    const current = this.dependencies.store
      .getSettings()
      .codexManagedAccounts.find((entry) => entry.id === account.id)
    if (current?.autoUseExpiringReset !== true || current.updatedAt !== account.updatedAt) {
      return
    }
    const previous = this.expiringResetStatuses.get(account.id)
    if (previous?.revision === account.updatedAt && previous.status === status) {
      return
    }
    this.expiringResetStatuses.set(account.id, { revision: account.updatedAt, status })
    this.publishAccountDetails()
  }

  onAccountDetailsChanged(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  private publishAccountDetails(): void {
    this.changeListeners.forEach((listener) => listener())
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
    const settings = this.dependencies.store.getSettings()
    const nextAccounts = settings.codexManagedAccounts.filter((entry) => entry.id !== accountId)
    const previousSelection = normalizeCodexRuntimeSelection(settings)
    const nextSelection = removeCodexAccountIdFromSelection(previousSelection, accountId)
    const nextActiveId =
      settings.activeCodexManagedAccountId === accountId ? null : nextSelection.host
    const names = withManagedAccountDisplayName(
      settings.managedAccountDisplayNames,
      'codex',
      accountId,
      null
    )

    this.saveSettings({
      codexManagedAccounts: nextAccounts,
      activeCodexManagedAccountId: nextActiveId,
      activeCodexManagedAccountIdsByRuntime: nextSelection,
      ...(names ? { managedAccountDisplayNames: names } : {})
    })
    this.dependencies.runtimeHome.syncForCurrentSelection()
    // Why: refresh blanks active usage bars, so run it only if a lane's selection changed (#24942).
    const selectionChanged = !isDeepStrictEqual(
      previousSelection,
      normalizeCodexRuntimeSelection(this.dependencies.store.getSettings())
    )
    if (account.managedHomeRuntime === 'host' && nextSelection.host === null) {
      this.dependencies.lifecycle.onHostSystemDefaultSelected?.()
    }

    await this.dependencies.removeManagedHome(account.managedHomePath, account.id)
    this.dependencies.rateLimits.evictInactiveCodexCache(accountId)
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
      this.publishAccountDetails()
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
          requestedTarget.wslDistro !== normalizedAccountTarget.wslDistro)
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
      effectiveTarget
    )
    const patch = {
      activeCodexManagedAccountId:
        effectiveTarget?.runtime === 'wsl' ? nextSelection.host : accountId,
      activeCodexManagedAccountIdsByRuntime: nextSelection
    }
    this.saveSettings(patch)
    await this.dependencies.configMirror.safeSyncToManagedHomes()
    this.dependencies.runtimeHome.syncForCurrentSelection(effectiveTarget)
    if (
      accountId === null &&
      normalizeCodexAccountSelectionTarget(effectiveTarget).runtime === 'host'
    ) {
      this.dependencies.lifecycle.onHostSystemDefaultSelected?.()
    }

    // Keep System default's last reading on its row, as an outgoing saved account's is kept.
    this.startQuotaRefresh(
      outgoingAccountId ?? hostSystemDefaultUsageId('codex', effectiveTarget),
      effectiveTarget
    )
    return this.snapshot()
  }

  // Notify every window of changes made by the CLI, paired clients, or other windows.
  saveSettings(patch: Partial<GlobalSettings>): void {
    this.dependencies.store.updateSettings(patch, { notifyListeners: true })
  }

  // A `codex login` run inside a managed home swaps its account; label the row with what actually runs (#22284).
  private adoptManagedHomeIdentities(): void {
    const settings = this.dependencies.store.getSettings()
    let changed = false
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
      if (!identity.email || !codexAuthIdentityContradictsAccount(identity, account)) {
        return account
      }
      console.warn(
        '[codex-accounts] Managed home holds a different Codex login; updating its label'
      )
      changed = true
      return {
        ...account,
        email: identity.email,
        providerAccountId: identity.providerAccountId,
        workspaceLabel: identity.workspaceLabel,
        workspaceAccountId: identity.workspaceAccountId,
        updatedAt: Date.now()
      }
    })
    if (changed) {
      this.dependencies.store.updateSettings({ codexManagedAccounts: accounts })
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
  }

  private startQuotaRefresh(
    outgoingAccountId: string | null | undefined,
    target: CodexAccountSelectionTarget | undefined
  ): void {
    void this.dependencies.rateLimits
      .refreshForCodexAccountChange(outgoingAccountId, target)
      .catch((error) => {
        console.error('[codex-accounts] Quota refresh after account change failed:', error)
      })
  }
}
