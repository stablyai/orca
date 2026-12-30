import { prefetchDefaultLogin, type ListingRouter } from './selection/claude-listing-logins'
import type {
  ClaudeAccountSignIn,
  ClaudeRateLimitAccountsState,
  ClaudeSignInRequest
} from '../../shared/agent-accounts/managed-account-types'
import { ClaudeAccountRegistration } from './sign-in/claude-account-registration'
import { claudeStateFileAsync, readClaudeFolderLoginAsync } from './sign-in/claude-account-folder'
import { withClaudeSystemDefaultSignInStatus } from './selection/claude-system-default-sign-in'
import {
  ClaudeAccountSelection,
  type ClaudeAccountRuntime,
  type ClaudeAccountSettings,
  type ClaudeAccountStore,
  type ClaudeAccountUsage
} from './selection/claude-account-selection'
import { runClaudeCommandProcess } from './sign-in/claude-command-process'
import { runClaudeLoginSession } from './sign-in/claude-login-session'
import { runClaudePastedCodeLogin } from './sign-in/claude-pasted-code-login'
import type { HostAccountSignInChannel } from '../../shared/agent-accounts/host-account-sign-in-types'
import type { ClaudeRuntimeAuthService } from './runtime-auth-service'
import type { ClaudeAccountSelectionTarget } from './selection/runtime-selection'
import {
  HostAccountMutationQueue,
  markManagedAccountSignedOut
} from '../providers/accounts/host-account-mutation-queue'
import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import { ClaudeSelectionNotifications } from './selection/claude-selection-notifications'
import { createSignInTracker } from '../telemetry/account-sign-in-telemetry'

// Sign-in only reads the proxy, so selection and registration never see network fields.
type ClaudeAccountServiceStore = Omit<ClaudeAccountStore, 'getSettings'> & {
  getSettings: () => ClaudeAccountSettings & NetworkProxySettings
}

export class ClaudeAccountService {
  private readonly mutations: HostAccountMutationQueue
  readonly accountMutationIdle = () => this.mutations.idle()

  private serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    return this.mutations.person(operation)
  }
  private readonly renameListeners = new Set<() => void>()
  private readonly notifications = new ClaudeSelectionNotifications()
  readonly onSelectionApplied = this.notifications.onSelectionApplied.bind(this.notifications)
  private pendingSignInLink: Promise<string | null> | null = null
  private openWslSignInLink: ((signInLink: string) => void) | null = null
  private readonly signIn = createSignInTracker(
    'claude',
    () => this.store.getSettings().claudeManagedAccounts
  )
  private readonly supersedePendingLogin = this.signIn.supersede
  private readonly selection: ClaudeAccountSelection
  private readonly registration: ClaudeAccountRegistration

  constructor(
    private readonly store: ClaudeAccountServiceStore,
    private readonly rateLimits: ClaudeAccountUsage,
    private readonly runtimeAuth: ClaudeAccountRuntime &
      Pick<ClaudeRuntimeAuthService, 'getRuntimeConfigDir'> & {
        router: ListingRouter
      },
    private readonly runLoginCommand = runClaudeCommandProcess,
    private readonly resolveBaseEnvironment?: () => Promise<Record<string, string>>
  ) {
    this.mutations = new HostAccountMutationQueue('claude', store, (id) =>
      runtimeAuth.router.coveredBySystemDefault(id)
    )
    this.selection = new ClaudeAccountSelection(store, rateLimits, runtimeAuth, (outcome) =>
      this.notifications.settled(outcome)
    )
    this.registration = new ClaudeAccountRegistration({
      store,
      rateLimits,
      runtimeAuth,
      selection: this.selection
    })
  }

  private readonly runProxiedLoginCommand: typeof runClaudeCommandProcess = (
    args,
    config,
    timeoutMs,
    options
  ) => {
    const { httpProxyUrl, httpProxyBypassRules } = this.store.getSettings()
    return this.runLoginCommand(args, config, timeoutMs, {
      ...options,
      resolveBaseEnvironment: this.resolveBaseEnvironment,
      networkProxySettings: { httpProxyUrl, httpProxyBypassRules }
    })
  }

  listAccounts(mode?: 'folders'): ClaudeRateLimitAccountsState {
    return this.selection.list(mode)
  }

  async listAccountsAsync(): Promise<ClaudeRateLimitAccountsState> {
    const { router } = this.runtimeAuth
    const accounts = this.store.getSettings().claudeManagedAccounts
    if (!accounts.length) {
      const prefetched = await prefetchDefaultLogin(router)
      return this.withSystemDefaultSignInStatus(this.selection.list(undefined, prefetched))
    }
    // Warm the cache, but recheck managed logins before selection can persist metadata.
    await Promise.allSettled([
      ...accounts
        .filter((account) => account.managedAuthRuntime !== 'wsl')
        .map(async ({ id }) => {
          const file = await claudeStateFileAsync(router.accountHome(id), router.userHome)
          return readClaudeFolderLoginAsync(file)
        }),
      router.systemDefaultLoginAsync()
    ])
    return this.withSystemDefaultSignInStatus(this.selection.list())
  }

  readonly withSystemDefaultSignInStatus = (
    state: ClaudeRateLimitAccountsState
  ): Promise<ClaudeRateLimitAccountsState> =>
    withClaudeSystemDefaultSignInStatus(state, () => this.runtimeAuth.router.systemDefaultHome())

  addAccount(
    target: ClaudeAccountSelectionTarget = {},
    copyLink = false
  ): Promise<ClaudeRateLimitAccountsState> {
    return this.signInHidden({ runtime: target.runtime, wslDistro: target.wslDistro }, copyLink)
  }

  reauthenticateAccount(
    accountId: string,
    copyLink = false
  ): Promise<ClaudeRateLimitAccountsState> {
    return this.signInHidden({ accountId }, copyLink)
  }

  private mutateAccounts(
    operation: () => Promise<ClaudeRateLimitAccountsState>,
    kind?: 'select',
    explicitPick?: string | null
  ): Promise<ClaudeRateLimitAccountsState> {
    return this.mutations.person(
      () => operation().then(this.withSystemDefaultSignInStatus),
      kind,
      explicitPick
    )
  }

  /** Adds a host account, or re-authenticates `accountId`, through a code pasted on another device. */
  signInWithPastedCode(
    channel: HostAccountSignInChannel,
    accountId?: string
  ): Promise<ClaudeRateLimitAccountsState> {
    this.supersedePendingLogin(true)
    const req: ClaudeSignInRequest = accountId ? { accountId } : { runtime: 'host' }
    return this.mutateAccounts(() => {
      const done = this.registration.signIn(req, (f) =>
        runClaudePastedCodeLogin(f, this.runProxiedLoginCommand, channel, this.signIn.setCancel)
      )
      return this.signIn.watch('pasted_code', req, done, channel)
    })
  }

  waitForSignInLink(): Promise<string | null> {
    return this.pendingSignInLink ?? Promise.resolve(null)
  }

  cancelPendingLogin(): boolean {
    return this.signIn.cancel()
  }

  /** The desktop supplies an opener; orcad leaves this unset. */
  setWslSignInLinkOpener(opener: ((signInLink: string) => void) | null): void {
    this.openWslSignInLink = opener
  }

  beginSignIn(request: ClaudeSignInRequest = {}): Promise<ClaudeAccountSignIn> {
    return this.serializeMutation(() => this.registration.begin(request))
  }

  finishSignIn(
    signIn: Omit<ClaudeAccountSignIn, 'configDir'>
  ): Promise<ClaudeRateLimitAccountsState> {
    return this.mutateAccounts(() => this.registration.finish(signIn))
  }

  /** Preserve saved accounts when cancelling sign-in. */
  cancelSignIn(signIn: Omit<ClaudeAccountSignIn, 'configDir'>): Promise<void> {
    return this.serializeMutation(() => this.registration.cancel(signIn))
  }

  removeAccount(accountId: string): Promise<ClaudeRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.mutateAccounts(() =>
      this.notifications.track(() =>
        this.registration.removeWithStagedCleanup(accountId, () => this.selection.remove(accountId))
      )
    )
  }

  // Outside the mutation queue: a pending sign-in can hold it for minutes, and this
  // synchronous write touches no state a queued account change reads.
  renameAccount(accountId: string, displayName: string | null): ClaudeRateLimitAccountsState {
    const before = this.store.getSettings().managedAccountDisplayNames
    const state = this.selection.rename(accountId, displayName)
    // Account streams otherwise republish only on usage changes; an unchanged name writes nothing.
    if (this.store.getSettings().managedAccountDisplayNames !== before) {
      for (const listener of this.renameListeners) {
        listener()
      }
    }
    return state
  }

  /** Listeners live as long as their account stream subscription. */
  onAccountRenamed(listener: () => void): () => void {
    this.renameListeners.add(listener)
    return () => {
      this.renameListeners.delete(listener)
    }
  }

  selectAccount(accountId: string | null): Promise<ClaudeRateLimitAccountsState> {
    return this.selectAccountForTarget(accountId)
  }

  selectAccountForTarget(
    accountId: string | null,
    target?: ClaudeAccountSelectionTarget
  ): Promise<ClaudeRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.mutateAccounts(
      () => this.notifications.track(() => this.selection.select(accountId, target)),
      'select',
      target?.runtime === 'wsl' ? undefined : accountId
    )
  }

  selectHostAccountIfIdle(
    accountId: string,
    beforeCommit: (stillIdle: () => boolean) => void,
    newLaunchOnly = false
  ) {
    return this.mutations.automaticSwitchIfIdle((stillIdle) =>
      this.notifications.track(
        () => this.selection.select(accountId, { runtime: 'host' }, () => beforeCommit(stillIdle)),
        newLaunchOnly
      )
    )
  }

  markAccountSignedOut(accountId: string, signedOutAt: number): Promise<void> {
    return this.serializeMutation(async () => {
      const next = markManagedAccountSignedOut(
        this.store.getSettings().claudeManagedAccounts,
        accountId,
        signedOutAt
      )
      if (next) {
        this.selection.saveSettings({ claudeManagedAccounts: next })
        this.rateLimits.evictInactiveClaudeCache(accountId)
      }
    })
  }

  getRuntimeConfigDir(target?: ClaudeAccountSelectionTarget): string {
    return this.runtimeAuth.getRuntimeConfigDir(target)
  }

  private signInHidden(
    request: ClaudeSignInRequest,
    copyLink: boolean
  ): Promise<ClaudeRateLimitAccountsState> {
    this.supersedePendingLogin(true)
    // Expose the link promise before queueing so the renderer can request it immediately.
    const signInLink = copyLink ? Promise.withResolvers<string | null>() : null
    this.pendingSignInLink = signInLink?.promise ?? null
    return this.mutateAccounts(async () => {
      try {
        const done = this.registration.signIn(request, (folder) =>
          runClaudeLoginSession(
            folder,
            {
              runCommand: this.runProxiedLoginCommand,
              setCancel: this.signIn.setCancel,
              openWslSignInLink: this.openWslSignInLink
            },
            signInLink?.resolve
          )
        )
        return await this.signIn.watch(copyLink ? 'copy_link' : 'browser', request, done)
      } finally {
        signInLink?.resolve(null)
        if (signInLink && this.pendingSignInLink === signInLink.promise) {
          this.pendingSignInLink = null
        }
      }
    })
  }
}
