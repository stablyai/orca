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
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../shared/agent-accounts/claude/claude-sign-in-link'
import type { HostAccountSignInChannel } from '../../shared/agent-accounts/host-account-sign-in-types'
import type { ClaudeRuntimeAuthService } from './runtime-auth-service'
import type { ClaudeAccountSelectionTarget } from './selection/runtime-selection'
import {
  HostAccountMutationQueue,
  markManagedAccountSignedOut
} from '../providers/accounts/host-account-mutation-queue'
import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import type { ClaudeSelectionOutcome } from './selection/claude-account-selection-sync'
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
  private readonly selectionListeners = new Set<(committed: () => boolean) => void>()
  /** Bumped whenever the saved selection settles: taken effect, or failed and restored. */
  private selectionRevision = 0
  /** A select or remove is running, so the saved selection may not have taken effect yet. */
  private selectionPending = false
  /** A check found the selection pending and stood down; whatever settles it rechecks. */
  private selectionRecheckOwed = false
  /** A failed change could not restore the earlier selection either: no check may act on what is
   *  saved until a later change settles. */
  private selectionRouteUnknown = false
  private pendingSignInLink: Promise<string | null> | null = null
  private pendingPastedCodeLink: Promise<string | null> | null = null
  private submitPendingCode: ((code: string) => void) | null = null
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
      this.selectionSettled(outcome)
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
    kind?: 'select'
  ): Promise<ClaudeRateLimitAccountsState> {
    return this.mutations.person(() => operation().then(this.withSystemDefaultSignInStatus), kind)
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

  waitForPastedCodeSignInLink(): Promise<string | null> {
    return this.pendingPastedCodeLink ?? Promise.resolve(null)
  }

  submitPendingLoginCode(code: string): void {
    if (!this.submitPendingCode) {
      throw new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)
    }
    this.submitPendingCode(code)
    this.signIn.setWay('pasted_code')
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
      this.trackSelection(() =>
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
      () => this.trackSelection(() => this.selection.select(accountId, target)),
      'select'
    )
  }

  selectHostAccountIfIdle(accountId: string, beforeCommit: (stillIdle: () => boolean) => void) {
    return this.mutations.automaticSwitchIfIdle((stillIdle) =>
      this.trackSelection(() =>
        this.selection.select(accountId, { runtime: 'host' }, () => beforeCommit(stillIdle))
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

  /** Called once a select, or a remove of the selected account, reaches new launches, whichever
   *  client made it, and again when a select fails and the earlier selection is restored. The account
   *  may be the same again. `committed` is false while another select or remove runs (whose end then
   *  tells listeners again) and once a later selection takes effect. */
  onSelectionApplied(listener: (committed: () => boolean) => void): () => void {
    this.selectionListeners.add(listener)
    return () => {
      this.selectionListeners.delete(listener)
    }
  }

  private async trackSelection<T>(change: () => Promise<T>): Promise<T> {
    this.selectionPending = true
    try {
      return await change()
    } finally {
      // It failed before saving anything (a restore settles itself): nothing moved.
      if (this.selectionPending && !this.selectionRouteUnknown) {
        this.selectionSettled('unchanged')
      }
    }
  }

  /** `moved`: the saved selection changed for new launches (or a failed change restored it). */
  private selectionSettled(outcome: ClaudeSelectionOutcome): void {
    if (outcome === 'unknown') {
      // Stays pending: every check stands down until a later change settles and tells them again.
      this.selectionRouteUnknown = true
      this.selectionRevision += 1
      this.selectionRecheckOwed = true
      return
    }
    this.selectionPending = false
    this.selectionRouteUnknown = false
    if (outcome === 'moved') {
      this.selectionRevision += 1
    } else if (!this.selectionRecheckOwed) {
      // Nothing changed and no check stood down: earlier notifications stay committed.
      return
    }
    this.selectionRecheckOwed = false
    const revision = this.selectionRevision
    const committed = () => {
      if (this.selectionPending) {
        this.selectionRecheckOwed = true
        return false
      }
      return this.selectionRevision === revision
    }
    for (const listener of this.selectionListeners) {
      try {
        listener(committed)
      } catch (error) {
        console.warn('[claude-accounts] A selection listener failed:', error)
      }
    }
  }

  getRuntimeConfigDir(target?: ClaudeAccountSelectionTarget): string {
    return this.runtimeAuth.getRuntimeConfigDir(target)
  }

  private signInHidden(
    request: ClaudeSignInRequest,
    copyLink: boolean
  ): Promise<ClaudeRateLimitAccountsState> {
    this.supersedePendingLogin(true)
    // Expose the link promises before queueing so the renderer can request them immediately.
    const signInLink = copyLink ? Promise.withResolvers<string | null>() : null
    // Signing in again has no code form, so it must still fail when no browser link arrives.
    const pastedCodeLink =
      copyLink && !request.accountId ? Promise.withResolvers<string | null>() : null
    this.pendingSignInLink = signInLink?.promise ?? null
    this.pendingPastedCodeLink = pastedCodeLink?.promise ?? null
    let ownSubmit: ((code: string) => void) | null = null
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
            signInLink?.resolve,
            pastedCodeLink
              ? {
                  onLink: pastedCodeLink.resolve,
                  onBrowserLinkMissing: () => signInLink?.resolve(null),
                  setSubmit: (submit) => {
                    if (submit) {
                      ownSubmit = submit
                      this.submitPendingCode = submit
                    } else if (this.submitPendingCode === ownSubmit) {
                      this.submitPendingCode = null
                    }
                  }
                }
              : undefined
          )
        )
        return await this.signIn.watch(copyLink ? 'copy_link' : 'browser', request, done)
      } finally {
        signInLink?.resolve(null)
        pastedCodeLink?.resolve(null)
        if (signInLink && this.pendingSignInLink === signInLink.promise) {
          this.pendingSignInLink = null
        }
        if (pastedCodeLink && this.pendingPastedCodeLink === pastedCodeLink.promise) {
          this.pendingPastedCodeLink = null
        }
      }
    })
  }
}
