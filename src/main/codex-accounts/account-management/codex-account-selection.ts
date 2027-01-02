import { isDeepStrictEqual } from 'node:util'
import type {
  CodexManagedAccount,
  CodexRateLimitAccountsState,
  CodexSystemDefaultIdentity
} from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { defaultProviderAccountOrder } from '#shared/agent-accounts/provider-account-order'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexRuntimeHomeService } from '../runtime-home-service'
import type { CodexConfigMirror } from '../managed-homes/codex-config-mirror'
import type { CodexAuthIdentity as ResolvedCodexIdentity } from '../credentials/codex-auth-identity'
import { hasStoredCodexSubscription } from '../credentials/managed-codex-auth-readiness'
import { adoptCodexManagedHomeIdentities } from './codex-managed-home-identity-adoption'
import type { CodexAccountServiceLifecycle } from './codex-account-service-types'
import { toCodexManagedAccountSummary } from './codex-account-service-types'
import {
  assertCodexRemovalLogin,
  type CodexRemovalHome,
  codexHomeLeftMessage,
  type CodexRemovalExpected
} from './codex-removal-identity'
import type { ManagedHomeRemoval } from '../managed-homes/codex-managed-home-lifecycle'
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
  /** Ownership-checked reads of any home, WSL included, for a confirmed removal. */
  removalHome: CodexRemovalHome
  /** False when the home could stay on disk with its sign-in. */
  removeManagedHome: (
    candidatePath: string,
    expectedAccountId: string
  ) => Promise<ManagedHomeRemoval>
  discardResetAttempts: (accountId: string) => Promise<void>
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

  /** Refuses a confirmed removal whose row vanished or now signs in another email or workspace. */
  async assertRemovalEmail(accountId: string, ...expected: CodexRemovalExpected) {
    const account = this.requireAccount(accountId)
    await assertCodexRemovalLogin(this.dependencies.removalHome, account, ...expected)
  }

  async remove(accountId: string, ...expected: CodexRemovalExpected) {
    await this.assertRemovalEmail(accountId, ...expected)
    const account = this.requireAccount(accountId)
    const settings = this.dependencies.store.getSettings()
    const previousSelection = normalizeCodexRuntimeSelection(settings)
    const nextSelection = removeCodexAccountIdFromSelection(previousSelection, accountId)
    const nextActiveId =
      settings.activeCodexManagedAccountId === accountId ? null : nextSelection.host

    this.dependencies.rateLimits.deleteAccountReadings?.('codex', accountId)
    this.saveSettings({
      activeCodexManagedAccountId: nextActiveId,
      activeCodexManagedAccountIdsByRuntime: nextSelection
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

    let homeRemoval: ManagedHomeRemoval
    try {
      // The row goes only after its home's cleanup ran, so an interrupted removal can be retried.
      homeRemoval = await this.dependencies.removeManagedHome(account.managedHomePath, account.id)
      // A delayed save could bring back a row without its login after a crash.
      await this.dependencies.store.updateSettingsAndFlush(
        {},
        {
          notifyListeners: true,
          deriveUpdates: ({ codexManagedAccounts, managedAccountDisplayNames: display }) => {
            const names = withManagedAccountDisplayName(display, 'codex', accountId, null)
            return {
              codexManagedAccounts: codexManagedAccounts.filter((entry) => entry.id !== accountId),
              ...(names ? { managedAccountDisplayNames: names } : {})
            }
          }
        }
      )
      this.dependencies.rateLimits.evictInactiveCodexCache(accountId)
      this.dependencies.rateLimits.deleteAccountReadings?.('codex', accountId)
      try {
        await this.dependencies.discardResetAttempts(accountId)
      } catch (error) {
        // Removal already succeeded; retain the ledger's safety guards if cleanup fails.
        console.warn('[codex-accounts] Removed account, but credit ledger cleanup failed:', error)
      }
    } finally {
      // A failed cleanup or save keeps the cleared selection, so its usage must not stay the removed account's.
      if (selectionChanged) {
        const accountTarget = getCodexSelectionTargetForAccount(account)
        this.startQuotaRefresh(
          getSelectedCodexAccountIdForTarget(settings, accountTarget) === accountId
            ? accountId
            : undefined,
          accountTarget
        )
      }
    }
    const state = await this.snapshot()
    return homeRemoval === 'removed'
      ? state
      : { ...state, cleanupWarning: codexHomeLeftMessage(account.managedHomePath, homeRemoval) }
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

  private adoptManagedHomeIdentities(): void {
    const { accounts, learnedUserId, labelChanged } = adoptCodexManagedHomeIdentities(
      this.dependencies.store.getSettings().codexManagedAccounts,
      this.dependencies.readIdentityFromHostHome
    )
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
