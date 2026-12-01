import { execFileSync, spawn } from 'node:child_process'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { assertWslDistroAllowed } from '@orca/process-host/wsl-distro-allowlist'
import type { WindowsHostInteractiveLoginSpawn } from '../providers/shell-launch/windows/windows-interactive-login-spawn'
import type {
  CodexManagedAccount,
  CodexManagedAccountSummary,
  CodexRateLimitAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import type { CodexRateLimitResetResult } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { CodexResetCreditExpectedScope } from '../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type { CodexRuntimeHomeService } from './runtime-home-service'
import type { Store } from '../persistence/loading-store/store'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { admitSelfInitiatedTreeKill } from '../pty/process-retirement/own-chromium-tree-kill-guard'
import type { CodexAccountSelectionTarget } from '../../shared/agent-accounts/codex/codex-selection-lane'
import { CodexAccountIdentity } from './credentials/codex-account-identity'
import {
  codexAuthIdentityContradictsAccount,
  type CodexAuthIdentity as ResolvedCodexIdentity
} from './credentials/codex-auth-identity'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { CodexConfigMirror } from './managed-homes/codex-config-mirror'
import { runCodexLoginSession, type CodexLoginChild } from './login/codex-login-session'
import { CodexManagedHomePath } from './managed-homes/codex-managed-home-path'
import { CodexManagedHomeLifecycle } from './managed-homes/codex-managed-home-lifecycle'
import { CodexResetCreditCoordinator } from './reset-credits/codex-reset-credit-coordinator'
import { CodexAccountSelection } from './account-management/codex-account-selection'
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

const WINDOWS_LOGIN_TREE_KILL_TIMEOUT_MS = 5_000

function killLoginProcessTree(
  child: CodexLoginChild,
  interactiveLogin?: WindowsHostInteractiveLoginSpawn | null
): void {
  const pid = interactiveLogin?.getTerminationPid?.() ?? child.pid
  if (
    process.platform === 'win32' &&
    typeof pid === 'number' &&
    (child.exitCode ?? child.signalCode) === null &&
    // Record only attempted kills; Electron-owned PIDs fall back to a direct signal.
    admitSelfInitiatedTreeKill({
      pid,
      site: 'codex-account-login-teardown',
      scope: 'win-taskkill-tree'
    })
  ) {
    try {
      // Kill descendants too: their Windows file handles can block post-login home operations.
      execFileSync(windowsSystem32Binary('taskkill.exe'), ['/pid', String(pid), '/t', '/f'], {
        windowsHide: true,
        timeout: WINDOWS_LOGIN_TREE_KILL_TIMEOUT_MS,
        stdio: 'ignore'
      })
      return
    } catch {
      // If the tree already exited, still try signaling the direct child.
    }
  }
  child.kill()
}

export class CodexAccountService {
  // Serialize settings read-modify-write operations to prevent overlapping account changes losing updates.
  private mutationQueue: Promise<unknown> = Promise.resolve()
  private readonly renameListeners = new Set<() => void>()
  private cancelPendingCodexLogin: (() => boolean) | null = null
  private pendingLoginUrl: string | null = null
  private readonly pendingLoginUrlListeners = new Set<(url: string | null) => void>()
  private openWslLoginUrl: ((url: string) => void) | null = null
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
    lifecycle: CodexAccountServiceLifecycle = {}
  ) {
    this.managedHomePaths = new CodexManagedHomePath()
    this.managedHomes = new CodexManagedHomeLifecycle(this.managedHomePaths)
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
      getSnapshot: () => this.getSnapshot(),
      toSummary: (account) => this.toSummary(account)
    })
    this.selection = new CodexAccountSelection({
      store,
      rateLimits,
      runtimeHome,
      configMirror: this.configMirror,
      lifecycle,
      resolveSystemDefault: async () =>
        this.identity.resolveSystemDefault(await this.configMirror.readHostModelProvider()),
      readIdentityFromHostHome: (path, accountId) =>
        this.identity.readFromTrustedHome(
          this.managedHomePaths.assertHostOwnership(path, accountId)
        ),
      removeManagedHome: (path, accountId) => this.safeRemoveManagedHome(path, accountId),
      discardResetAttempts: (accountId) => this.resetCredits.discardForRemovedAccount(accountId)
    })
    this.registration = new CodexAccountRegistration({
      store,
      rateLimits,
      runtimeHome,
      readIdentityFromHome: (path, accountId) => this.readIdentityFromHome(path, accountId),
      selection: this.selection,
      configMirror: this.configMirror,
      managedHomePaths: this.managedHomePaths,
      managedHomes: this.managedHomes,
      login: (managedHomePath) => this.runCodexLogin(managedHomePath)
    })
    // Host homes finish within this tick; a WSL home's check runs in the distro, off the main thread.
    void this.configMirror.safeSyncToManagedHomes()
  }

  /** Expose runtime-home status without preparing a launch home. */
  get runtimeHomeService(): CodexRuntimeHomeService {
    return this.runtimeHome
  }

  private serializeMutation<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(fn, fn)
    this.mutationQueue = next.catch(() => {})
    return next
  }

  listAccounts(): Promise<CodexRateLimitAccountsState> {
    return this.selection.list()
  }

  async addAccount(target?: CodexAccountAddTarget): Promise<CodexRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.serializeMutation(() => this.registration.add(target))
  }

  /** Adds a host account, or re-authenticates `accountId`, through a device code opened on another device. */
  async signInWithDeviceCode(
    channel: HostAccountSignInChannel,
    accountId?: string
  ): Promise<CodexRateLimitAccountsState> {
    this.supersedePendingLogin()
    const login = (home: string): Promise<void> => this.runCodexLogin(home, channel)
    return this.serializeMutation(() =>
      accountId
        ? this.registration.reauthenticate(accountId, undefined, login)
        : this.registration.add({ runtime: 'host' }, login)
    )
  }

  cancelPendingLogin(): boolean {
    return this.cancelPendingCodexLogin?.() ?? false
  }

  /** Pending sign-in link for late-joining renderers. */
  getPendingLoginUrl(): string | null {
    return this.pendingLoginUrl
  }

  /** Listeners live for the process lifetime; no teardown is returned. */
  onPendingLoginUrlChanged(listener: (url: string | null) => void): void {
    this.pendingLoginUrlListeners.add(listener)
  }

  /** The desktop supplies a WSL link opener; orcad leaves it unset. */
  setWslLoginUrlOpener(opener: ((url: string) => void) | null): void {
    this.openWslLoginUrl = opener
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

  // Cancel before queueing: abandoned logins hold the slot needed by later user account actions.
  // Background resets share the queue without superseding logins.
  private supersedePendingLogin(): void {
    if (this.cancelPendingLogin()) {
      console.info('[codex-accounts] Cancelled a pending Codex login superseded by a new request.')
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
    this.supersedePendingLogin()
    return this.serializeMutation(() => this.registration.reauthenticate(accountId, options))
  }

  async removeAccount(accountId: string): Promise<CodexRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.serializeMutation(() => this.selection.remove(accountId))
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
    return this.serializeMutation(() => this.selection.select(accountId))
  }

  async selectAccountForTarget(
    accountId: string | null,
    target?: CodexAccountSelectionTarget
  ): Promise<CodexRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.serializeMutation(() => this.selection.select(accountId, target))
  }

  consumeRateLimitResetCredit(
    idempotencyKey: string,
    expectedScope: CodexResetCreditExpectedScope
  ): Promise<CodexResetCreditConsumeResult> {
    return this.resetCredits.consume(idempotencyKey, expectedScope)
  }

  async consumeCurrentRateLimitResetCredit(): Promise<CodexRateLimitResetResult> {
    return this.resetCredits.consumeCurrent()
  }

  getSnapshot(): Promise<CodexRateLimitAccountsState> {
    return this.selection.snapshot()
  }

  assertChatAccountSignedIn(accountId: string): void {
    const account = this.selection.requireAccount(accountId)
    const home = this.runtimeHome.resolveCodexAccountHomeForChat(accountId)
    let identity: ResolvedCodexIdentity
    try {
      identity = this.identity.readFromTrustedHome(home)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        throw new Error('This Codex account needs to sign in again.')
      }
      throw error
    }
    if (
      (!identity.email && !identity.providerAccountId) ||
      codexAuthIdentityContradictsAccount(identity, account)
    ) {
      throw new Error('This Codex account needs to sign in again.')
    }
  }

  private readIdentityFromHome(
    managedHomePath: string,
    expectedAccountId: string
  ): Promise<ResolvedCodexIdentity> {
    return this.identity.readFromHome(managedHomePath, expectedAccountId)
  }

  private toSummary(account: CodexManagedAccount): CodexManagedAccountSummary {
    return toCodexManagedAccountSummary(
      account,
      this.store.getSettings().managedAccountDisplayNames
    )
  }

  private safeRemoveManagedHome(candidatePath: string, expectedAccountId: string): Promise<void> {
    return this.managedHomes.safeRemove(candidatePath, expectedAccountId)
  }

  private async runCodexLogin(
    managedHomePath: string,
    deviceChannel?: HostAccountSignInChannel
  ): Promise<void> {
    // A device flow cancelled while queued must never spawn a login.
    if (deviceChannel?.signal.aborted) {
      throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
    }
    // Capture this login so a late abort cannot cancel a newer flow.
    let cancelThisLogin: (() => boolean) | null = null
    const cancelForChannel = (): void => {
      cancelThisLogin?.()
    }
    deviceChannel?.signal.addEventListener('abort', cancelForChannel, { once: true })
    try {
      await runCodexLoginSession(managedHomePath, {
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
        setCancel: (cancel) => {
          this.cancelPendingCodexLogin = cancel
          cancelThisLogin = cancel
        },
        onAuthUrl: (url) => this.setPendingLoginUrl(url),
        openWslAuthUrl: this.openWslLoginUrl,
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
      deviceChannel?.signal.removeEventListener('abort', cancelForChannel)
      // Clear the link and cancellation handle when their login server ends.
      this.cancelPendingCodexLogin = null
      this.setPendingLoginUrl(null)
    }
  }
}
