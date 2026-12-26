import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  getSystemDefaultDisplayName,
  SYSTEM_DEFAULT_NAME_ID,
  normalizeManagedAccountDisplayName,
  withManagedAccountDisplayName
} from '#shared/agent-accounts/managed-account-display-names'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { clearUnsharedClaudeHomeHolds } from '../../rate-limits/providers/claude/claude-usage-holds'
import type { DefaultLogin, SelectionRouter } from './claude-listing-logins'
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
  claudeSelectionApplier,
  type ClaudeSelectionOutcome
} from './claude-account-selection-sync'
import {
  resolveObservedClaudeFolderSummary,
  savedClaudeManagedAccountSummary
} from './observed-claude-managed-login'

export const CLAUDE_ACCOUNT_FOLDER_IN_USE_MESSAGE =
  "Orca couldn't delete this Claude account's folder. Quit any Claude running in this account, then remove it again."

type ClaudeAccountListMode = 'folders' | 'rename'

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
  router: SelectionRouter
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

  list(mode?: ClaudeAccountListMode, prefetched?: DefaultLogin): ClaudeRateLimitAccountsState {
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
    const observed =
      !accounts.length && prefetched?.configDir === userConfigDir ? prefetched : undefined
    const login =
      mode === 'folders'
        ? null
        : observed
          ? observed.login
          : readClaudeFolderLogin(claudeStateFile(userConfigDir), 5_000)
    const copied = login && (observed?.copied ?? router.copiedLoginIntoSystemDefault())
    return {
      accounts,
      systemDefaultDisplayName: getSystemDefaultDisplayName(
        settings.managedAccountDisplayNames,
        'claude'
      ),
      activeAccountId: selection.host,
      activeAccountIdsByRuntime: { host: selection.host, wsl: selection.wsl },
      ...(accounts.length && { systemDefaultHome: router.systemDefaultHome() }),
      ...(login && { systemDefaultEmail: login.email }),
      ...(login?.organizationUuid && { systemDefaultOrganizationUuid: login.organizationUuid }),
      ...(copied && { systemDefaultMayBeCopied: true })
    }
  }

  private summarize(
    account: ClaudeManagedAccount,
    mode?: ClaudeAccountListMode
  ): ClaudeManagedAccountSummary {
    if (account.managedAuthRuntime === 'wsl') {
      const summary = this.savedSummary(account)
      return savedWslClaudeAccountHome(account) ? summary : { ...summary, needsSignIn: true }
    }
    const home = this.runtimeAuth.router.accountHome(account.id)
    if (mode === 'folders') {
      return { ...this.savedSummary(account), home }
    }
    const login = readClaudeFolderLogin(claudeStateFile(home))
    if (login) {
      const settings = this.store.getSettings()
      return resolveObservedClaudeFolderSummary(account, home, login, {
        readOnly: mode === 'rename',
        accounts: settings.claudeManagedAccounts,
        names: settings.managedAccountDisplayNames,
        saveSettings: (patch) => this.saveSettings(patch),
        findAccount: (id) => this.findAccount(id),
        evictCache: (id) => this.rateLimits.evictInactiveClaudeCache(id)
      })
    }
    const summary = this.savedSummary(account)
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

  async remove(accountId: string): Promise<ClaudeRateLimitAccountsState> {
    const account = this.requireAccount(accountId)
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
    try {
      await this.runtimeAuth.removeAccountFolder(accountId, target)
    } catch (error) {
      console.warn('[claude-accounts] Could not delete the account folder:', error)
      throw new Error(CLAUDE_ACCOUNT_FOLDER_IN_USE_MESSAGE)
    }
    const { claudeManagedAccounts, managedAccountDisplayNames: display } = this.store.getSettings()
    const accounts = claudeManagedAccounts.filter((entry) => entry.id !== accountId)
    const names = withManagedAccountDisplayName(display, 'claude', accountId, null)
    this.rateLimits.deleteAccountReadings?.('claude', accountId)
    this.saveSettings({
      claudeManagedAccounts: accounts,
      ...(names ? { managedAccountDisplayNames: names } : {})
    })
    this.rateLimits.evictInactiveClaudeCache(accountId)
    const { router } = this.runtimeAuth
    const toH = (a: ClaudeManagedAccount) => ({
      configDir:
        a.managedAuthRuntime === 'wsl' ? savedWslClaudeAccountHome(a) : router.accountHome(a.id),
      runtime: a.managedAuthRuntime,
      wslDistro: a.wslDistro
    })
    const sys = target.runtime === 'wsl' ? [] : [router.systemDefaultHome(), router.userConfigDir()]
    clearUnsharedClaudeHomeHolds(account, accounts, toH, sys)
    await this.runtimeAuth.syncForCurrentSelection(target)
    this.refreshUsage(wasSelected ? accountId : undefined, target)
    this.rateLimits.deleteAccountReadings?.('claude', accountId)
    return this.list()
  }

  /** Names only; the account's record, sign-in and selection stay untouched. */
  rename(accountId: string, displayName: string | null): ClaudeRateLimitAccountsState {
    if (accountId !== SYSTEM_DEFAULT_NAME_ID) {
      this.requireAccount(accountId)
    }
    const names = withManagedAccountDisplayName(
      this.store.getSettings().managedAccountDisplayNames,
      'claude',
      accountId,
      normalizeManagedAccountDisplayName(displayName)
    )
    if (names) {
      this.saveSettings({ managedAccountDisplayNames: names })
    }
    // A name change must not prune a selection or reconcile a saved folder during sign-in.
    return this.list('rename')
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
      effectiveTarget,
      beforeCommit ? 'automatic' : 'person'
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
