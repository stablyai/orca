import type { ClaudeAccountSwitchRunningSessions } from '../../../../shared/agent-accounts/claude/claude-account-switch-settings'
import { hasAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { stopOpenCodeChats } from '../../../opencode/accounts/opencode-account-removal'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import type {
  ClaudeAccountSelectedHandler,
  ClaudeAccountSelectResult,
  ClaudeAccountSignIn,
  ClaudeRateLimitAccountsState,
  ClaudeSignInRequest,
  CodexRateLimitAccountsState,
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'
import type { CodexResetCreditRejectedBeforeProviderReason } from '../../../codex-accounts/account-management/codex-account-service-types'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type {
  HostAccountSignInChannel,
  HostAccountSignInProvider,
  HostAccountSignInStatus
} from '../../../../shared/agent-accounts/host-account-sign-in-types'
import type {
  CodexRateLimitResetOutcome,
  RuntimeTargetUsageProvider
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { CodexResetCreditExpectedScope } from '../../../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type { CommitMessageAgentEnvironmentResolvers } from '../../../text-generation/execution/commit-message-agent-environment'
import {
  getClaudeSelectionTargetForAccount,
  getSelectedClaudeAccountIdInState,
  type ClaudeAccountSelectionTarget
} from '../../../claude-accounts/selection/runtime-selection'
import {
  ACCOUNTS_MANAGED_BY_DESKTOP_ERROR_CODE,
  hostAccountsManagedByDesktopMessage,
  type HostAccountLaunchEnv
} from '../../../../shared/agent-launch/startup/host-account-launch-env'
import type { HostClaudeProfileRefresh } from './host-claude-profile-refresh'
import { HostAccountLaunchEnvState } from './host-account-launch-env-state'
import { subscribeRuntimeAccountChanges } from './runtime-account-change-subscription'
import type { AccountUsageUpdate } from '../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import {
  readRuntimeAccountsSnapshot,
  readStreamDataAccountsSnapshot,
  type RuntimeAccountsStreamSnapshot
} from './runtime-account-snapshot'
import type { ManagedAccountNameProvider } from '../../../../shared/agent-accounts/managed-account-display-names'
import type { AccountsSnapshot, RuntimeAccountServices } from './runtime-account-services'
import { withCodexUsageRetry } from '../../../rate-limits/providers/codex/codex-usage-refresh-retry'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

export type CodexRateLimitResetRpcResult = {
  scope: CodexResetCreditExpectedScope
  snapshot: AccountsSnapshot
} & (
  | { outcome: CodexRateLimitResetOutcome }
  | {
      status: 'rejectedBeforeProvider'
      retryDisposition: 'discardAttempt'
      reason: CodexResetCreditRejectedBeforeProviderReason
    }
)

export class RuntimeAccountController {
  private services: RuntimeAccountServices | null = null
  readonly onRateLimits = new Set<(service: RateLimitService) => void>()
  private commitMessageAgentEnvironment: CommitMessageAgentEnvironmentResolvers | null = null
  private readonly hostAccounts = new HostAccountLaunchEnvState(() => this.services !== null)

  constructor(
    private readonly onClaudeAccountSelected: ClaudeAccountSelectedHandler = async () => undefined,
    private readonly beforeOpenCodeRemoval?: (accountId: string) => Promise<void>
  ) {}

  setServices(services: RuntimeAccountServices): void {
    // Start the queued cleanup of quarantined profiles even when no account UI opens.
    if (hasAppEnvironment()) {
      getManagedDataAccountService()
    }
    this.services = services
    this.onRateLimits.forEach((listener) => listener(services.rateLimits))
  }

  setCommitMessageAgentEnvironment(resolvers: CommitMessageAgentEnvironmentResolvers): void {
    this.commitMessageAgentEnvironment = resolvers
  }

  getCommitMessageAgentEnvironment(): CommitMessageAgentEnvironmentResolvers | undefined {
    return this.commitMessageAgentEnvironment ?? this.hostAccounts.commitMessageAgentEnvironment()
  }

  /** Refused where this host has account services of its own: they already decide every launch. */
  setHostLaunchEnv(launchEnv: HostAccountLaunchEnv): void {
    this.hostAccounts.setHostLaunchEnv(launchEnv)
  }

  /** orcad's store: starts from the last pushed env, so launches before a reconnect keep it. */
  restoreHostLaunchEnv(
    saved: HostAccountLaunchEnv | null,
    persist: (launchEnv: HostAccountLaunchEnv) => void,
    options: { expectDesktopPush?: boolean; refreshClaudeProfile?: HostClaudeProfileRefresh } = {}
  ): void {
    this.hostAccounts.restoreHostLaunchEnv(saved, persist, options)
  }

  /** Before a launch for `agent` this host starts: the first account push, then a Claude refresh. */
  prepareHostAgentLaunch(agent: string | null | undefined): Promise<void> {
    return this.hostAccounts.prepareHostAgentLaunch(agent)
  }

  /** The desktop-selected account env for a process `agent` starts here; empty when none. */
  hostLaunchEnvFor(agent: string | null | undefined): Readonly<Record<string, string>> {
    return this.hostAccounts.hostLaunchEnvFor(agent)
  }

  /** Null where the desktop that owns this host's accounts polls usage instead (a WSL host). */
  usageRateLimits(): RateLimitService | null {
    return this.services?.rateLimits ?? null
  }

  /** Refuses where no poller would read a saved key, so a save is never reported for nothing. */
  requireUsageRateLimits(): RateLimitService {
    return this.requireServices().rateLimits
  }

  getClaudeConfigDirectory(target: ClaudeAccountSelectionTarget): string | null {
    return this.services?.claudeAccounts.getRuntimeConfigDir(target) ?? null
  }

  getClaudeAccountsSnapshot(mode?: 'folders'): ClaudeRateLimitAccountsState {
    return this.requireServices().claudeAccounts.listAccounts(mode)
  }

  /** Undefined on a host whose desktop manages its Claude accounts. */
  async readClaudeAccountsAsync() {
    return this.services?.claudeAccounts.listAccountsAsync()
  }

  async getSnapshot(): Promise<AccountsSnapshot> {
    const { snapshot } = await readRuntimeAccountsSnapshot(this.requireServices(), () =>
      this.dataAccountsSnapshot()
    )
    return snapshot
  }

  async getStreamSnapshot(): Promise<RuntimeAccountsStreamSnapshot> {
    return readRuntimeAccountsSnapshot(this.requireServices(), readStreamDataAccountsSnapshot)
  }

  dataAccountsSnapshot(): Pick<AccountsSnapshot, 'opencode' | 'devin' | 'muse'> {
    if (!hasAppEnvironment()) {
      return {}
    }
    const service = getManagedDataAccountService()
    return {
      opencode: service.list('opencode'),
      devin: service.list('devin'),
      muse: service.list('muse')
    }
  }

  async addDataFromHome(
    provider: ManagedDataAccountProvider,
    sourceDataHome: string,
    label: string,
    sourceConfigHome?: string
  ): Promise<ManagedDataAccountsState> {
    const state = await getManagedDataAccountService().add(
      provider,
      sourceDataHome,
      label,
      sourceConfigHome
    )
    if (provider === 'muse') {
      this.services?.rateLimits.syncMuseAccountSelection(state.activeAccountId)
    }
    return state
  }

  async selectData(
    provider: ManagedDataAccountProvider,
    accountId: string | null
  ): Promise<ManagedDataAccountsState> {
    const state = await getManagedDataAccountService().select(provider, accountId)
    if (provider === 'muse') {
      this.services?.rateLimits.syncMuseAccountSelection(state.activeAccountId)
    }
    return state
  }

  async removeData(
    provider: ManagedDataAccountProvider,
    accountId: string
  ): Promise<ManagedDataAccountsState> {
    const state = await getManagedDataAccountService().remove(
      provider,
      accountId,
      provider === 'opencode'
        ? async (id, integrations) => {
            await this.beforeOpenCodeRemoval?.(id)
            await stopOpenCodeChats(id, integrations)
          }
        : undefined
    )
    if (provider === 'muse') {
      this.services?.rateLimits.syncMuseAccountSelection(state.activeAccountId)
    }
    return state
  }

  async refreshForMobile(displayedAccounts?: readonly RuntimeTargetUsageProvider[]): Promise<void> {
    const { rateLimits } = this.requireServices()
    // Only the phone's Refresh names its displayed accounts; the stream's fallback refresh does not.
    const duringPhoneRefresh = <T>(read: () => Promise<T>): Promise<T> =>
      displayedAccounts ? withCodexUsageRetry(read) : read()
    const readSavedCodexAccounts = () => rateLimits.fetchInactiveCodexAccountsOnOpen()
    await Promise.allSettled([
      duringPhoneRefresh(() => rateLimits.refresh(displayedAccounts)),
      // The Codex pass keeps the Refresh retry window open after the RPC stops waiting.
      withTimeout(duringPhoneRefresh(readSavedCodexAccounts), 10_000, undefined)
    ])
    void rateLimits.fetchInactiveAntigravityAccountsOnOpen().catch(() => {})
  }

  async refreshForMobileSubscriber(): Promise<void> {
    const { rateLimits } = this.requireServices()
    await Promise.allSettled([
      rateLimits.refreshIfStale(),
      rateLimits.fetchInactiveCodexAccountsOnOpen()
    ])
  }

  /** Desktop switches go through IPC and handle their own sessions; this path moves the others. */
  async selectClaude(
    accountId: string | null,
    options: {
      movesRunningSessions?: true
      runningSessions?: ClaudeAccountSwitchRunningSessions
      answersAsk?: true
      answersAskId?: string
    } = {}
  ): Promise<ClaudeAccountSelectResult> {
    const { claudeAccounts } = this.requireServices()
    if (options.movesRunningSessions) {
      return claudeAccounts.selectAccount(accountId)
    }
    const before = claudeAccounts.listAccounts()
    // An answer to Ask selects nothing, so it can never undo a later switch.
    const after = options.answersAsk
      ? await claudeAccounts.withSystemDefaultSignInStatus(before)
      : await claudeAccounts.selectAccount(accountId)
    const account = before.accounts.find((candidate) => candidate.id === accountId)
    const target: ClaudeAccountSelectionTarget = account
      ? getClaudeSelectionTargetForAccount(account)
      : { runtime: 'host' }
    const runningSessions = await this.onClaudeAccountSelected({
      target,
      before: { state: before, accountId: getSelectedClaudeAccountIdInState(before, target) },
      after: { state: after, accountId: getSelectedClaudeAccountIdInState(after, target) },
      ...(options.runningSessions ? { runningSessions: options.runningSessions } : {}),
      ...(options.answersAsk ? { answersAskFor: accountId } : {}),
      ...(options.answersAsk && options.answersAskId ? { answersAskId: options.answersAskId } : {})
    })
    return runningSessions
      ? ({ ...after, runningSessions } satisfies AddedReplyField<
          ClaudeAccountSelectResult,
          'runningSessions'
        >)
      : after
  }

  selectCodex(accountId: string | null): Promise<CodexRateLimitAccountsState> {
    return this.requireServices().codexAccounts.selectAccount(accountId)
  }

  hostAccountSelection(provider: 'claude' | 'codex') {
    return provider === 'claude' ? this.services?.claudeAccounts : this.services?.codexAccounts
  }

  selectCodexForTarget(
    accountId: string | null,
    target: CodexAccountSelectionTarget
  ): Promise<CodexRateLimitAccountsState> {
    return this.requireServices().codexAccounts.selectAccountForTarget(accountId, target)
  }

  async consumeCodexResetCredit(
    idempotencyKey: string,
    expectedScope: CodexResetCreditExpectedScope
  ): Promise<CodexRateLimitResetRpcResult> {
    const { claudeAccounts, codexAccounts } = this.requireServices()
    const result = await codexAccounts.consumeRateLimitResetCredit(idempotencyKey, expectedScope)
    // A phone replaces its whole snapshot with this one, so it keeps the OpenCode and Devin profiles.
    const snapshot = {
      ...readStreamDataAccountsSnapshot(),
      claude: await claudeAccounts.listAccountsAsync(),
      codex: result.codex,
      rateLimits: result.rateLimits
    }
    if ('status' in result) {
      return {
        status: result.status,
        retryDisposition: result.retryDisposition,
        reason: result.reason,
        scope: result.scope,
        snapshot
      }
    }
    return { outcome: result.outcome, scope: result.scope, snapshot }
  }

  removeClaude(accountId: string): Promise<ClaudeRateLimitAccountsState> {
    return this.requireServices().claudeAccounts.removeAccount(accountId)
  }

  beginClaudeSignIn(request: ClaudeSignInRequest): Promise<ClaudeAccountSignIn> {
    return this.requireServices().claudeAccounts.beginSignIn(request)
  }

  finishClaudeSignIn(
    signIn: Omit<ClaudeAccountSignIn, 'configDir'>
  ): Promise<ClaudeRateLimitAccountsState> {
    return this.requireServices().claudeAccounts.finishSignIn(signIn)
  }

  cancelClaudeSignIn(signIn: Omit<ClaudeAccountSignIn, 'configDir'>): Promise<void> {
    return this.requireServices().claudeAccounts.cancelSignIn(signIn)
  }

  /** Adds, or re-authenticates `accountId`, a host account whose login a client on another device finishes. */
  async runHostSignIn(
    provider: HostAccountSignInProvider,
    channel: HostAccountSignInChannel,
    accountId?: string
  ): Promise<Pick<HostAccountSignInStatus, 'claude' | 'codex'>> {
    const { claudeAccounts, codexAccounts } = this.requireServices()
    return provider === 'claude'
      ? { claude: await claudeAccounts.signInWithPastedCode(channel, accountId) }
      : { codex: await codexAccounts.signInWithDeviceCode(channel, accountId) }
  }

  removeCodex(accountId: string): Promise<CodexRateLimitAccountsState> {
    return this.requireServices().codexAccounts.removeAccount(accountId)
  }

  renameAccount(
    provider: 'claude',
    id: string,
    name: string | null
  ): Promise<ClaudeRateLimitAccountsState>
  renameAccount(
    provider: 'codex',
    id: string,
    name: string | null
  ): Promise<CodexRateLimitAccountsState>
  renameAccount(provider: ManagedAccountNameProvider, id: string, name: string | null) {
    const { claudeAccounts, codexAccounts } = this.requireServices()
    return provider === 'claude'
      ? claudeAccounts.withSystemDefaultSignInStatus(claudeAccounts.renameAccount(id, name))
      : codexAccounts.renameAccount(id, name)
  }

  addCodexFromHome(
    sourceHome: string,
    target?: { runtime?: 'host' | 'wsl'; wslDistro?: string | null }
  ): Promise<CodexRateLimitAccountsState> {
    return this.requireServices().codexAccounts.addAccountFromHome(sourceHome, target)
  }

  onChanged(
    listener: (snapshot: RuntimeAccountsStreamSnapshot) => void,
    onUsage?: (
      updates: AccountUsageUpdate[],
      legacy: AccountUsageUpdate[],
      revision: number
    ) => void
  ): () => void {
    return subscribeRuntimeAccountChanges(
      this.requireServices(),
      {
        stream: () => this.getStreamSnapshot(),
        dataAccounts: readStreamDataAccountsSnapshot
      },
      listener,
      onUsage
    )
  }

  private requireServices(): RuntimeAccountServices {
    if (!this.services) {
      throw this.hostAccounts.current
        ? Object.assign(
            new Error(hostAccountsManagedByDesktopMessage(this.hostAccounts.current.wslDistro)),
            { code: ACCOUNTS_MANAGED_BY_DESKTOP_ERROR_CODE }
          )
        : new Error('Account services are not configured on this runtime')
    }
    return this.services
  }
}
