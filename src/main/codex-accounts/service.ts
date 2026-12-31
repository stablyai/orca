import { spawn } from 'node:child_process'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { assertWslDistroAllowed } from '@orca/process-host/wsl-distro-allowlist'
import type { WindowsHostInteractiveLoginSpawn } from '../providers/shell-launch/windows/windows-interactive-login-spawn'
import type { CodexRateLimitAccountsState } from '../../shared/agent-accounts/managed-account-types'
import type { ShownCodexResetResult } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  CodexResetCreditExpectedScope,
  ShownCodexResetOffer
} from '../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type { CodexRuntimeHomeService } from './runtime-home-service'
import type { Store } from '../persistence/loading-store/store'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { terminateWindowsProcessTree } from '../pty/process-retirement/windows-process-tree-kill'
import type { CodexAccountSelectionTarget } from '../../shared/agent-accounts/codex/codex-selection-lane'
import { CodexAccountIdentity } from './credentials/codex-account-identity'
import { CodexConfigMirror } from './managed-homes/codex-config-mirror'
import {
  buildCodexLoginProxyEnv,
  runCodexLoginSession,
  type CodexLoginChild
} from './login/codex-login-session'
import { CodexManagedHomePath } from './managed-homes/codex-managed-home-path'
import { CodexManagedHomeLifecycle } from './managed-homes/codex-managed-home-lifecycle'
import { CodexResetCreditCoordinator } from './reset-credits/codex-reset-credit-coordinator'
import { CodexAccountSelection } from './account-management/codex-account-selection'
import {
  HostAccountMutationQueue,
  markManagedAccountSignedOut
} from '../providers/accounts/host-account-mutation-queue'
import { CodexAccountRegistration } from './account-management/codex-account-registration'
import type {
  CodexAccountAddTarget,
  CodexAccountReauthenticateOptions,
  CodexAccountServiceLifecycle,
  CodexResetCreditConsumeResult
} from './account-management/codex-account-service-types'
import { toCodexManagedAccountSummary } from './account-management/codex-account-service-types'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '../../shared/agent-accounts/codex/codex-auth-errors'
import type { HostAccountSignInChannel } from '../../shared/agent-accounts/host-account-sign-in-types'
import { createSignInTracker, type PendingSignIn } from '../telemetry/account-sign-in-telemetry'

async function killLoginProcessTree(
  child: CodexLoginChild,
  interactiveLogin?: WindowsHostInteractiveLoginSpawn | null
): Promise<void> {
  const pid = interactiveLogin?.getTerminationPid?.() ?? child.pid
  if (
    process.platform === 'win32' &&
    typeof pid === 'number' &&
    (child.exitCode ?? child.signalCode) === null
  ) {
    const killed = await terminateWindowsProcessTree(pid, {
      site: 'codex-account-login-teardown'
    }).catch(() => false)
    if (killed) {
      return
    }
  }
  child.kill()
}

export class CodexAccountService {
  // Serialize settings read-modify-write operations to prevent overlapping account changes losing updates.
  private readonly mutations: HostAccountMutationQueue
  readonly accountMutationIdle = () => this.mutations.idle()

  private serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    return this.mutations.person(operation)
  }
  private readonly renameListeners = new Set<() => void>()
  private readonly selectionListeners = new Set<(committed: () => boolean) => void>()
  private selectionRevision = 0
  private selectionPending = false
  private selectionRecheckOwed = false
  private pendingLoginUrl: string | null = null
  private readonly pendingLoginUrlListeners = new Set<(url: string | null) => void>()
  private openLoginUrl: ((url: string) => void) | null = null
  private readonly signIn = createSignInTracker(
    'codex',
    () => this.store.getSettings().codexManagedAccounts
  )
  private readonly supersedePendingLogin = this.signIn.supersede
  private readonly identity: CodexAccountIdentity
  private readonly configMirror: CodexConfigMirror
  private readonly managedHomePaths: CodexManagedHomePath
  private readonly managedHomes: CodexManagedHomeLifecycle
  private readonly resetCredits: CodexResetCreditCoordinator
  private readonly selection: CodexAccountSelection
  private readonly registration: CodexAccountRegistration

  constructor(
    private readonly store: Store,
    rateLimits: RateLimitService,
    private readonly runtimeHome: CodexRuntimeHomeService,
    lifecycle: CodexAccountServiceLifecycle = {},
    private readonly resolveBaseEnvironment?: () => Promise<Record<string, string>>
  ) {
    this.mutations = new HostAccountMutationQueue('codex', store)
    this.managedHomePaths = new CodexManagedHomePath()
    this.managedHomes = new CodexManagedHomeLifecycle(this.managedHomePaths, (home) =>
      runtimeHome.whenRunningAccountHistoryPassEnds(home)
    )
    this.identity = new CodexAccountIdentity((path, accountId) =>
      this.managedHomePaths.assert(path, accountId)
    )
    this.configMirror = new CodexConfigMirror(store, (path, accountId) =>
      this.managedHomePaths.assert(path, accountId)
    )
    this.resetCredits = new CodexResetCreditCoordinator({
      store,
      rateLimits,
      runtimeHome,
      managedHomePaths: this.managedHomePaths,
      serializeMutation: (operation) => this.serializeMutation(operation),
      getSnapshot: () => this.selection.snapshot(),
      toSummary: (account) =>
        toCodexManagedAccountSummary(account, store.getSettings().managedAccountDisplayNames)
    })
    this.selection = new CodexAccountSelection({
      store,
      rateLimits,
      runtimeHome,
      configMirror: this.configMirror,
      lifecycle,
      resolveSystemDefault: async () =>
        this.identity.resolveSystemDefault(await this.configMirror.readHostLoginConfig()),
      readIdentityFromHostHome: (path, accountId, validate) =>
        this.identity.readFromTrustedHome(
          this.managedHomePaths.assertHostOwnership(path, accountId),
          validate
        ),
      removeManagedHome: this.managedHomes.safeRemove.bind(this.managedHomes),
      discardResetAttempts: (accountId) => this.resetCredits.discardForRemovedAccount(accountId),
      selectionApplied: (outcome) => this.selectionSettled(outcome)
    })
    this.registration = new CodexAccountRegistration({
      store,
      rateLimits,
      runtimeHome,
      readIdentityFromHome: this.identity.readFromHome.bind(this.identity),
      selection: this.selection,
      configMirror: this.configMirror,
      managedHomePaths: this.managedHomePaths,
      managedHomes: this.managedHomes,
      onAccountReauthenticated: lifecycle.onAccountReauthenticated
    })
    // Host homes finish within this tick; a WSL home's check runs in the distro, off the main thread.
    void this.configMirror.safeSyncToManagedHomes()
  }

  /** Expose runtime-home status without preparing a launch home. */
  get runtimeHomeService(): CodexRuntimeHomeService {
    return this.runtimeHome
  }

  listAccounts(): Promise<CodexRateLimitAccountsState> {
    return this.selection.list()
  }

  async addAccount(target?: CodexAccountAddTarget): Promise<CodexRateLimitAccountsState> {
    const attempt = this.signIn.begin()
    const way = target?.copyLink ? 'copy_link' : 'browser'
    const login = (home: string) => this.runCodexLogin(attempt, home, undefined, target?.copyLink)
    const queued = this.serializeMutation(() =>
      attempt.watch(way, target ?? {}, () => this.registration.add(target, login))
    )
    return queued.finally(attempt.end)
  }

  /** Adds a host account, or re-authenticates `accountId`, through a device code opened on another device. */
  async signInWithDeviceCode(
    channel: HostAccountSignInChannel,
    accountId?: string
  ): Promise<CodexRateLimitAccountsState> {
    const attempt = this.signIn.begin()
    const login = (home: string): Promise<void> => this.runCodexLogin(attempt, home, channel)
    const queued = this.serializeMutation(() => {
      const done = () =>
        accountId
          ? this.registration.reauthenticate(accountId, undefined, login)
          : this.registration.add({ runtime: 'host' }, login)
      return attempt.watch('device', { accountId }, done, channel)
    })
    return queued.finally(attempt.end)
  }

  cancelPendingLogin(): boolean {
    return this.signIn.cancel()
  }

  /** Pending sign-in link for late-joining renderers. */
  getPendingLoginUrl(): string | null {
    return this.pendingLoginUrl
  }

  /** Subscribe to pending sign-in link updates; returns a teardown function. */
  onPendingLoginUrlChanged(listener: (url: string | null) => void): () => void {
    this.pendingLoginUrlListeners.add(listener)
    return () => {
      this.pendingLoginUrlListeners.delete(listener)
    }
  }

  /** The desktop supplies a link opener; orcad leaves it unset. */
  setLoginUrlOpener(opener: ((url: string) => void) | null): void {
    this.openLoginUrl = opener
  }

  private setPendingLoginUrl(url: string | null): void {
    // Suppress duplicate login-link broadcasts to every window.
    if (this.pendingLoginUrl === url) {
      return
    }
    this.pendingLoginUrl = url
    for (const listener of this.pendingLoginUrlListeners) {
      listener(url)
    }
  }

  /** Import credentials from a terminal login on a headless host. */
  async addAccountFromHome(
    sourceHome: string,
    target?: CodexAccountAddTarget
  ): Promise<CodexRateLimitAccountsState> {
    return this.serializeMutation(() => this.registration.addFromHome(sourceHome, target))
  }

  async reauthenticateAccount(
    accountId: string,
    options?: CodexAccountReauthenticateOptions
  ): Promise<CodexRateLimitAccountsState> {
    const attempt = this.signIn.begin()
    const login = (home: string) => this.runCodexLogin(attempt, home)
    const run = () => this.registration.reauthenticate(accountId, options, login)
    const queued = this.serializeMutation(() => attempt.watch('browser', { accountId }, run))
    return queued.finally(attempt.end)
  }

  async removeAccount(accountId: string): Promise<CodexRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.serializeMutation(() => this.trackSelection(() => this.selection.remove(accountId)))
  }

  // Outside the mutation queue: a pending sign-in can hold it for minutes, and this
  // synchronous write touches no state a queued account change reads.
  renameAccount(
    accountId: string,
    displayName: string | null
  ): Promise<CodexRateLimitAccountsState> {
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

  async selectAccount(accountId: string | null): Promise<CodexRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.mutations.person(
      () => this.trackSelection(() => this.selection.select(accountId)),
      'select'
    )
  }

  async selectAccountForTarget(
    accountId: string | null,
    target?: CodexAccountSelectionTarget
  ): Promise<CodexRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.mutations.person(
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

  /** Called once a select, or a remove of the selected account, reaches new launches. */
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
      if (this.selectionPending) {
        this.selectionSettled('unchanged')
      }
    }
  }

  private selectionSettled(outcome: 'moved' | 'unchanged'): void {
    this.selectionPending = false
    if (outcome === 'moved') {
      this.selectionRevision += 1
    } else if (!this.selectionRecheckOwed) {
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
        console.warn('[codex-accounts] A selection listener failed:', error)
      }
    }
  }

  markAccountSignedOut(accountId: string, signedOutAt: number): Promise<void> {
    return this.serializeMutation(async () => {
      const next = markManagedAccountSignedOut(
        this.store.getSettings().codexManagedAccounts,
        accountId,
        signedOutAt
      )
      if (next) {
        this.store.updateSettings({ codexManagedAccounts: next })
      }
    })
  }

  consumeRateLimitResetCredit(
    idempotencyKey: string,
    expectedScope: CodexResetCreditExpectedScope
  ): Promise<CodexResetCreditConsumeResult> {
    return this.resetCredits.consume(idempotencyKey, expectedScope)
  }

  consumeShownRateLimitResetCredit(
    shown: ShownCodexResetOffer | null
  ): Promise<ShownCodexResetResult> {
    return this.resetCredits.consumeShown(shown)
  }

  private async runCodexLogin(
    attempt: PendingSignIn,
    managedHomePath: string,
    deviceChannel?: HostAccountSignInChannel,
    copyLink = false
  ): Promise<void> {
    attempt.check()
    // A device flow cancelled while queued must never spawn a login.
    if (deviceChannel?.signal.aborted) {
      throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
    }
    deviceChannel?.signal.addEventListener('abort', attempt.cancel, { once: true })
    try {
      const settings = this.store.getSettings()
      await runCodexLoginSession(managedHomePath, {
        resolveBaseEnvironment: this.resolveBaseEnvironment,
        configuredCommand: settings.agentCmdOverrides?.codex,
        proxyEnv: buildCodexLoginProxyEnv(settings),
        wslCommand: windowsSystem32Binary('wsl.exe'),
        spawn: ({ command, args, env, stdio }) => {
          assertWslDistroAllowed(command, args)
          return spawn(command, args, {
            stdio,
            // Hide the outer wrapper; the dedicated login console remains visible.
            windowsHide: true,
            env
          })
        },
        killProcessTree: killLoginProcessTree,
        setCancel: attempt.setCancel,
        onAuthUrl: (url) => this.setPendingLoginUrl(url),
        copyLink,
        openAuthUrl: copyLink ? null : this.openLoginUrl,
        ...(deviceChannel
          ? {
              deviceAuth: {
                onPrompt: ({ url, userCode }) =>
                  deviceChannel.onPrompt({ url, userCode, needsCode: false })
              }
            }
          : {})
      })
    } finally {
      deviceChannel?.signal.removeEventListener('abort', attempt.cancel)
      // Clear the link and cancellation handle when their login server ends.
      attempt.setCancel(null)
      this.setPendingLoginUrl(null)
    }
  }
}
