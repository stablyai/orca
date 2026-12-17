import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  assertManagedAccountEmail,
  normalizeManagedAccountDisplayName,
  withManagedAccountDisplayName
} from '../../../shared/agent-accounts/managed-account-display-names'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { claudeStateFile, readClaudeFolderLogin } from '../sign-in/claude-account-folder'
import { invalidateClaudeLoginRenewalChecks } from '../runtime-auth/claude-login-renewal-due'
import { savedWslClaudeAccountHome } from '../profiles/wsl/claude-profile-wsl-paths'
import type { ClaudeRuntimeAuthService } from '../runtime-auth-service'
import {
  getClaudeSelectionTargetForAccount,
  getClaudeWslSelectionKey,
  getSelectedClaudeAccountIdForTarget,
  normalizeClaudeAccountSelectionTarget,
  normalizeClaudeRuntimeSelection,
  pruneInvalidClaudeRuntimeSelection,
  removeClaudeAccountIdFromSelection,
  setSelectedClaudeAccountIdForTarget,
  type ClaudeAccountSelectionTarget
} from './runtime-selection'
import { hostSystemDefaultUsageId } from '../../../shared/agent-accounts/host-system-default-usage'
import { CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE } from '../../../shared/agent-accounts/claude/claude-sign-in-link'
import {
  accountHoldsNoLogin,
  CLAUDE_WSL_ACCOUNT_FOLDER_LEFT_MESSAGE,
  claudeAccountRemovalPatch,
  claudeSelectionApplier,
  removeClaudeAccountFolderOrRestore,
  type ClaudeSelectionOutcome
} from './claude-account-selection-sync'
import {
  observedClaudeManagedLogin,
  savedClaudeManagedAccountSummary
} from './observed-claude-managed-login'

export type ClaudeAccountSettings = Pick<
  GlobalSettings,
  | 'claudeManagedAccounts'
  | 'activeClaudeManagedAccountId'
  | 'activeClaudeManagedAccountIdsByRuntime'
  | 'managedAccountDisplayNames'
  | 'automaticAccountSwitchFloors'
>

export type ClaudeAccountStore = {
  getSettings: () => ClaudeAccountSettings
  updateSettings: (
    patch: Partial<ClaudeAccountSettings>,
    options?: { notifyListeners?: boolean }
  ) => unknown
}

export type ClaudeAccountRuntime = Pick<
  ClaudeRuntimeAuthService,
  'syncForCurrentSelection' | 'publishAll' | 'removeAccountFolder' | 'prepareAccountFolder'
> & {
  router: Pick<
    ClaudeRuntimeAuthService['router'],
    | 'accountHome'
    | 'userConfigDir'
    | 'systemDefaultHome'
    | 'copiedLoginIntoSystemDefault'
    | 'coveredBySystemDefault'
  >
}

export type ClaudeAccountUsage = Pick<
  RateLimitService,
  'evictInactiveClaudeCache' | 'refreshForClaudeAccountChange'
> &
  Partial<Pick<RateLimitService, 'deleteAccountReadings'>>

export class ClaudeAccountSelection {
  constructor(
    private readonly store: ClaudeAccountStore,
    private readonly rateLimits: ClaudeAccountUsage,
    private readonly runtimeAuth: ClaudeAccountRuntime,
    /** A saved selection reached new launches (`moved`: running agents may need to follow it). */
    private readonly selectionApplied: (outcome: ClaudeSelectionOutcome) => void = () => {}
  ) {}

  /** Saves and publishes a selection, restoring the earlier one on failure. */
  private readonly applySelection = claudeSelectionApplier(
    () => this.runtimeAuth,
    (patch) => this.saveSettings(patch),
    (outcome) => this.selectionApplied(outcome)
  )

  list(mode?: 'folders'): ClaudeRateLimitAccountsState {
    if (!mode) {
      this.pruneSelection()
    }
    const settings = this.store.getSettings()
    const selection = normalizeClaudeRuntimeSelection(settings)
    const accounts = settings.claudeManagedAccounts
      .map((account): ClaudeManagedAccountSummary => {
        try {
          return this.summarize(account, mode)
        } catch (error) {
          console.warn('[claude-accounts] Could not read account folder:', error)
          return { ...this.savedSummary(account), needsSignIn: true }
        }
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const { router } = this.runtimeAuth
    const userConfigDir = router.userConfigDir()
    const login =
      !mode && accounts.length ? readClaudeFolderLogin(claudeStateFile(userConfigDir), 5_000) : null
    return {
      accounts,
      activeAccountId: selection.host,
      activeAccountIdsByRuntime: selection,
      ...(accounts.length && { systemDefaultHome: router.systemDefaultHome() }),
      ...(login && { systemDefaultEmail: login.email }),
      ...(login?.organizationUuid && { systemDefaultOrganizationUuid: login.organizationUuid }),
      ...(login && router.copiedLoginIntoSystemDefault() && { systemDefaultMayBeCopied: true })
    }
  }

  private summarize(account: ClaudeManagedAccount, mode?: 'folders'): ClaudeManagedAccountSummary {
    let summary = this.savedSummary(account)
    if (account.managedAuthRuntime === 'wsl') {
      return savedWslClaudeAccountHome(account) ? summary : { ...summary, needsSignIn: true }
    }
    const home = this.runtimeAuth.router.accountHome(account.id)
    if (mode === 'folders') {
      return { ...summary, home }
    }
    const login = readClaudeFolderLogin(claudeStateFile(home))
    if (login) {
      const settings = this.store.getSettings()
      const observed = observedClaudeManagedLogin(settings.claudeManagedAccounts, account, login)
      if (observed) {
        try {
          this.saveSettings({ claudeManagedAccounts: observed })
        } catch (error) {
          console.warn('[claude-accounts] Could not save the observed login:', error)
        }
        // Settings can commit before a listener throws.
        const saved = this.findAccount(account.id) ?? account
        if (saved.email !== account.email || saved.organizationUuid !== account.organizationUuid) {
          this.rateLimits.evictInactiveClaudeCache(account.id)
        }
        summary = this.savedSummary(saved)
      }
      return { ...summary, ...login, home }
    }
    return this.runtimeAuth.router.coveredBySystemDefault(account.id)
      ? { ...summary, home, runsOnSystemDefault: true }
      : { ...summary, home, needsSignIn: true }
  }

  private savedSummary(account: ClaudeManagedAccount): ClaudeManagedAccountSummary {
    return savedClaudeManagedAccountSummary(
      account,
      this.store.getSettings().managedAccountDisplayNames
    )
  }

  async remove(accountId: string, expectedEmail?: string): Promise<ClaudeRateLimitAccountsState> {
    const account = this.requireAccount(accountId)
    // The email the account list shows, which its folder's login can update.
    assertManagedAccountEmail(
      expectedEmail,
      () => this.list().accounts.find((entry) => entry.id === accountId)?.email ?? account.email
    )
    const settings = this.store.getSettings()
    const target = getClaudeSelectionTargetForAccount(account)
    const wasSelected = getSelectedClaudeAccountIdForTarget(settings, target) === accountId
    const nextSelection = removeClaudeAccountIdFromSelection(
      normalizeClaudeRuntimeSelection(settings),
      accountId
    )
    await this.applySelection(settings, target, {
      activeClaudeManagedAccountId:
        settings.activeClaudeManagedAccountId === accountId ? null : nextSelection.host,
      activeClaudeManagedAccountIdsByRuntime: nextSelection
    })
    this.selectionApplied(wasSelected ? 'moved' : 'unchanged')
    const folderRemoved = await removeClaudeAccountFolderOrRestore(
      this.runtimeAuth,
      accountId,
      target,
      wasSelected &&
        (() =>
          this.applySelection(this.store.getSettings(), target, settings).then(() =>
            this.selectionApplied('moved')
          ))
    )
    this.rateLimits.deleteAccountReadings?.('claude', accountId)
    this.saveSettings(claudeAccountRemovalPatch(this.store.getSettings(), accountId))
    await this.runtimeAuth.syncForCurrentSelection(target)
    this.rateLimits.evictInactiveClaudeCache(accountId)
    this.refreshUsage(wasSelected ? accountId : undefined, target)
    this.rateLimits.deleteAccountReadings?.('claude', accountId)
    if (folderRemoved === false) {
      throw new Error(CLAUDE_WSL_ACCOUNT_FOLDER_LEFT_MESSAGE)
    }
    return this.list()
  }

  /** Names only; the account's record, sign-in and selection stay untouched. */
  rename(accountId: string, displayName: string | null): ClaudeRateLimitAccountsState {
    this.requireAccount(accountId)
    const names = withManagedAccountDisplayName(
      this.store.getSettings().managedAccountDisplayNames,
      'claude',
      accountId,
      normalizeManagedAccountDisplayName(displayName)
    )
    if (names) {
      this.saveSettings({ managedAccountDisplayNames: names })
    }
    return this.list()
  }

  async select(
    accountId: string | null,
    target?: ClaudeAccountSelectionTarget,
    beforeCommit?: () => void
  ): Promise<ClaudeRateLimitAccountsState> {
    let effectiveTarget = target
    if (accountId !== null) {
      const account = this.requireAccount(accountId)
      const accountTarget = getClaudeSelectionTargetForAccount(account)
      const requested = normalizeClaudeAccountSelectionTarget(target ?? accountTarget)
      const owned = normalizeClaudeAccountSelectionTarget(accountTarget)
      if (
        requested.runtime !== owned.runtime ||
        (requested.wslDistro !== null &&
          getClaudeWslSelectionKey(requested.wslDistro) !==
            getClaudeWslSelectionKey(owned.wslDistro))
      ) {
        throw new Error('That Claude account belongs to a different runtime.')
      }
      const { needsSignIn, home, runsOnSystemDefault } = this.summarize(account)
      if (needsSignIn || (home && !runsOnSystemDefault && (await accountHoldsNoLogin(home)))) {
        throw new Error(CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE)
      }
      effectiveTarget = accountTarget
    }
    beforeCommit?.()
    const previous = this.store.getSettings()
    const outgoingAccountId = getSelectedClaudeAccountIdForTarget(previous, effectiveTarget)
    const nextSelection = setSelectedClaudeAccountIdForTarget(
      normalizeClaudeRuntimeSelection(previous),
      accountId,
      effectiveTarget
    )
    await this.applySelection(previous, effectiveTarget, {
      activeClaudeManagedAccountId:
        effectiveTarget?.runtime === 'wsl' ? nextSelection.host : accountId,
      activeClaudeManagedAccountIdsByRuntime: nextSelection
    })
    this.selectionApplied('moved')
    this.refreshUsage(
      outgoingAccountId ?? hostSystemDefaultUsageId('claude', effectiveTarget),
      effectiveTarget,
      beforeCommit ? { skipFetch: true } : undefined
    )
    return this.list()
  }

  /** Usage failures must not undo account changes. */
  refreshUsage(
    outgoingAccountId: string | null | undefined,
    target: ClaudeAccountSelectionTarget | undefined,
    options?: { skipFetch?: boolean }
  ): void {
    void this.rateLimits
      .refreshForClaudeAccountChange(outgoingAccountId ?? undefined, target, options)
      .catch((error: unknown) => console.warn('[claude-accounts] Usage unavailable:', error))
  }

  findAccount(accountId: string): ClaudeManagedAccount | undefined {
    return this.store.getSettings().claudeManagedAccounts.find((entry) => entry.id === accountId)
  }

  requireAccount(accountId: string): ClaudeManagedAccount {
    const account = this.findAccount(accountId)
    if (!account) {
      throw new Error('That Claude account no longer exists.')
    }
    return account
  }

  saveSettings(patch: Partial<ClaudeAccountSettings>): void {
    if (
      patch.claudeManagedAccounts ||
      patch.activeClaudeManagedAccountId !== undefined ||
      patch.activeClaudeManagedAccountIdsByRuntime
    ) {
      invalidateClaudeLoginRenewalChecks()
    }
    this.store.updateSettings(patch, { notifyListeners: true })
  }

  private pruneSelection(): void {
    const settings = this.store.getSettings()
    const current = normalizeClaudeRuntimeSelection(settings)
    const next = pruneInvalidClaudeRuntimeSelection(current, settings.claudeManagedAccounts)
    if (
      next.host !== settings.activeClaudeManagedAccountId ||
      JSON.stringify(next) !== JSON.stringify(current)
    ) {
      try {
        this.saveSettings({
          activeClaudeManagedAccountId: next.host,
          activeClaudeManagedAccountIdsByRuntime: next
        })
      } catch (error) {
        console.warn('[claude-accounts] Could not save pruned selection:', error)
      }
    }
  }
}
