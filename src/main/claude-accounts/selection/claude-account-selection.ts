import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { defaultProviderAccountOrder } from '#shared/agent-accounts/provider-account-order'
import {
  normalizeManagedAccountDisplayName,
  withManagedAccountDisplayName
} from '../../../shared/agent-accounts/managed-account-display-names'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { clearUnsharedClaudeHomeHolds } from '../../rate-limits/providers/claude/claude-usage-holds'
import type { DefaultLogin, SelectionRouter } from './claude-listing-logins'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { claudeStateFile, readClaudeFolderLogin } from '../sign-in/claude-account-folder'
import { track } from '../../telemetry/client'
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
import type { Store } from '../../persistence/loading-store/store'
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
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

export const CLAUDE_ACCOUNT_FOLDER_IN_USE_MESSAGE =
  "Orca couldn't delete this Claude account's folder. Quit any Claude running in this account, then remove it again."

type StateAdds<Field extends keyof ClaudeRateLimitAccountsState> = AddedReplyField<
  ClaudeRateLimitAccountsState,
  Field
>
type SummaryAdds<Field extends keyof ClaudeManagedAccountSummary> = AddedReplyField<
  ClaudeManagedAccountSummary,
  Field
>

export type ClaudeAccountSettings = Pick<
  GlobalSettings,
  | 'claudeManagedAccounts'
  | 'activeClaudeManagedAccountId'
  | 'activeClaudeManagedAccountIdsByRuntime'
  | 'managedAccountDisplayNames'
  | 'automaticAccountSwitchFloors'
>

export type ClaudeAccountStore = Pick<Store, 'updateSettingsAndFlush'> & {
  getSettings: () => ClaudeAccountSettings
  updateSettings: (
    patch: Partial<ClaudeAccountSettings>,
    options?: { notifyListeners?: boolean }
  ) => unknown
}

export type ClaudeAccountRuntime = Pick<
  ClaudeRuntimeAuthService,
  'syncForCurrentSelection' | 'publishAll' | 'prepareAccountFolder'
> & {
  removeAccountFolder: (
    accountId: string,
    target: ClaudeAccountSelectionTarget
  ) => Promise<EventProps<'claude_account_removed'>['result'] | void>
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

  list(mode?: 'folders', prefetched?: DefaultLogin): ClaudeRateLimitAccountsState {
    if (!mode) {
      this.pruneSelection()
    }
    const settings = this.store.getSettings()
    const selection = normalizeClaudeRuntimeSelection(settings)
    const accounts = defaultProviderAccountOrder(
      settings.claudeManagedAccounts.map((account): ClaudeManagedAccountSummary => {
        try {
          return this.summarize(account, mode)
        } catch (error) {
          console.warn('[claude-accounts] Could not read account folder:', error)
          return {
            ...this.savedSummary(account),
            needsSignIn: true
          } satisfies SummaryAdds<'needsSignIn'>
        }
      })
    )
    const { router } = this.runtimeAuth
    const userConfigDir = router.userConfigDir()
    const observed =
      !accounts.length && prefetched?.configDir === userConfigDir ? prefetched : undefined
    const login = mode
      ? null
      : observed
        ? observed.login
        : readClaudeFolderLogin(claudeStateFile(userConfigDir), 5_000)
    const copied = login && (observed?.copied ?? router.copiedLoginIntoSystemDefault())
    return {
      accounts,
      activeAccountId: selection.host,
      activeAccountIdsByRuntime: { host: selection.host, wsl: selection.wsl },
      ...(accounts.length &&
        ({
          systemDefaultHome: router.systemDefaultHome()
        } satisfies StateAdds<'systemDefaultHome'>)),
      ...(login && ({ systemDefaultEmail: login.email } satisfies StateAdds<'systemDefaultEmail'>)),
      ...(login?.organizationUuid &&
        ({
          systemDefaultOrganizationUuid: login.organizationUuid
        } satisfies StateAdds<'systemDefaultOrganizationUuid'>)),
      ...(copied &&
        ({ systemDefaultMayBeCopied: true } satisfies StateAdds<'systemDefaultMayBeCopied'>))
    }
  }

  private summarize(account: ClaudeManagedAccount, mode?: 'folders'): ClaudeManagedAccountSummary {
    if (account.managedAuthRuntime === 'wsl') {
      const summary = this.savedSummary(account)
      return savedWslClaudeAccountHome(account)
        ? summary
        : ({ ...summary, needsSignIn: true } satisfies SummaryAdds<'needsSignIn'>)
    }
    const home = this.runtimeAuth.router.accountHome(account.id)
    if (mode === 'folders') {
      return { ...this.savedSummary(account), home } satisfies SummaryAdds<'home'>
    }
    const login = readClaudeFolderLogin(claudeStateFile(home))
    if (login) {
      const settings = this.store.getSettings()
      return resolveObservedClaudeFolderSummary(account, home, login, {
        accounts: settings.claudeManagedAccounts,
        names: settings.managedAccountDisplayNames,
        saveSettings: (patch) => this.saveSettings(patch),
        findAccount: (id) => this.findAccount(id),
        evictCache: (id) => this.rateLimits.evictInactiveClaudeCache(id)
      })
    }
    const summary = this.savedSummary(account)
    return this.runtimeAuth.router.coveredBySystemDefault(account.id)
      ? ({ ...summary, home, runsOnSystemDefault: true } satisfies SummaryAdds<
          'home' | 'runsOnSystemDefault'
        >)
      : ({ ...summary, home, needsSignIn: true } satisfies SummaryAdds<'home' | 'needsSignIn'>)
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
    let cleanupResult: EventProps<'claude_account_removed'>['result']
    try {
      cleanupResult =
        (await this.runtimeAuth.removeAccountFolder(accountId, target)) ?? 'no_private_history'
    } catch (error) {
      console.warn('[claude-accounts] Could not delete the account folder:', error)
      track('claude_account_removed', { result: 'cleanup_failed' })
      throw new Error(CLAUDE_ACCOUNT_FOLDER_IN_USE_MESSAGE)
    }
    this.rateLimits.deleteAccountReadings?.('claude', accountId)
    invalidateClaudeLoginRenewalChecks()
    // A delayed save could bring back a row without its login after a crash.
    const { claudeManagedAccounts: accounts } = await this.store.updateSettingsAndFlush(
      {},
      {
        notifyListeners: true,
        deriveUpdates: ({ claudeManagedAccounts, managedAccountDisplayNames: display }) => {
          const names = withManagedAccountDisplayName(display, 'claude', accountId, null)
          return {
            claudeManagedAccounts: claudeManagedAccounts.filter(({ id }) => id !== accountId),
            ...(names ? { managedAccountDisplayNames: names } : {})
          }
        }
      }
    )
    track('claude_account_removed', { result: cleanupResult })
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
