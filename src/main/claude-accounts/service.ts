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
  private cancelPendingClaudeLogin: (() => boolean) | null = null
  private pendingSignInLink: Promise<string | null> | null = null
  private openWslSignInLink: ((signInLink: string) => void) | null = null
  private readonly selection: ClaudeAccountSelection
  private readonly registration: ClaudeAccountRegistration

  constructor(
    private readonly store: ClaudeAccountServiceStore,
    private readonly rateLimits: ClaudeAccountUsage,
    private readonly runtimeAuth: ClaudeAccountRuntime &
      Pick<ClaudeRuntimeAuthService, 'getRuntimeConfigDir'> & {
        router: Pick<ClaudeRuntimeAuthService['router'], 'userHome' | 'systemDefaultLoginAsync'>
      },
    private readonly runLoginCommand = runClaudeCommandProcess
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
      networkProxySettings: { httpProxyUrl, httpProxyBypassRules }
    })
  }

  listAccounts(mode?: 'folders'): ClaudeRateLimitAccountsState {
    return this.selection.list(mode)
  }

  /** `listAccounts` after reading, off main's thread, the state files it reads for each host
   *  account and System default: they share readClaudeFolderLogin's per-file cache, so its sync
   *  reads only stat them. A file it reads that this misses is still read, synchronously. */
  async listAccountsAsync(): Promise<ClaudeRateLimitAccountsState> {
    const { router } = this.runtimeAuth
    await Promise.allSettled([
      ...this.store
        .getSettings()
        .claudeManagedAccounts.filter((account) => account.managedAuthRuntime !== 'wsl')
        .map(async (account) =>
          readClaudeFolderLoginAsync(
            await claudeStateFileAsync(router.accountHome(account.id), router.userHome)
          )
        ),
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
    explicitPick?: string | null
  ): Promise<ClaudeRateLimitAccountsState> {
    return this.mutations.person(
      () => operation().then(this.withSystemDefaultSignInStatus),
      explicitPick
    )
  }

  /** Adds a host account, or re-authenticates `accountId`, through a code pasted on another device. */
  signInWithPastedCode(
    channel: HostAccountSignInChannel,
    accountId?: string
  ): Promise<ClaudeRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.mutateAccounts(() =>
      this.registration.signIn(accountId ? { accountId } : { runtime: 'host' }, (folder) =>
        runClaudePastedCodeLogin(folder, this.runProxiedLoginCommand, channel, (cancel) => {
          this.cancelPendingClaudeLogin = cancel
        })
      )
    )
  }

  waitForSignInLink(): Promise<string | null> {
    return this.pendingSignInLink ?? Promise.resolve(null)
  }

  cancelPendingLogin(): boolean {
    return this.cancelPendingClaudeLogin?.() ?? false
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
    this.supersedePendingLogin()
    return this.mutateAccounts(
      () => this.notifications.track(() => this.selection.select(accountId)),
      accountId
    )
  }

  selectAccountForTarget(
    accountId: string | null,
    target?: ClaudeAccountSelectionTarget
  ): Promise<ClaudeRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.mutateAccounts(
      () => this.notifications.track(() => this.selection.select(accountId, target)),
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
    this.supersedePendingLogin()
    // Expose the link promise before queueing so the renderer can request it immediately.
    const signInLink = copyLink ? Promise.withResolvers<string | null>() : null
    this.pendingSignInLink = signInLink?.promise ?? null
    return this.mutateAccounts(async () => {
      try {
        return await this.registration.signIn(request, (folder) =>
          runClaudeLoginSession(
            folder,
            {
              runCommand: this.runProxiedLoginCommand,
              setCancel: (cancel) => {
                this.cancelPendingClaudeLogin = cancel
              },
              openWslSignInLink: this.openWslSignInLink
            },
            signInLink?.resolve
          )
        )
      } finally {
        signInLink?.resolve(null)
        if (signInLink && this.pendingSignInLink === signInLink.promise) {
          this.pendingSignInLink = null
        }
      }
    })
  }

  // User actions cancel before queueing because the pending login holds the queue slot.
  private supersedePendingLogin(): void {
    if (this.cancelPendingLogin()) {
      console.info(
        '[claude-accounts] Cancelled a pending Claude login superseded by a new request.'
      )
    }
  }
}
