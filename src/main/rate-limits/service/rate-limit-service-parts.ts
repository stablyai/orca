import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import { AccountUsageRequests } from './account-usage-requests'
import { ActiveReadings } from './active-readings'
import { AntigravityUsage } from './antigravity-usage'
import { ClaudeUsageAccount } from './claude-usage-account'
import { ClaudeUsageCycle } from './claude-usage-cycle'
import { CodexResetCreditUse } from './codex-reset-credit-use'
import { CodexUsageAccount } from './codex-usage-account'
import { CodexUsageCycle } from './codex-usage-cycle'
import { CredentialChangeWatcher } from './credential-change-fingerprint'
import { FailureBackoff } from './failure-backoff'
import { FetchCycles } from './fetch-cycles'
import { InactiveClaudeUsage } from './inactive-claude-usage'
import { InactiveCodexResetScheduler } from './inactive-codex-reset-poll'
import { InactiveCodexUsage } from './inactive-codex-usage'
import { LiveClaudeUsage } from './live-claude-usage'
import { ProviderEnablement } from './provider-enablement'
import { ProviderUsageGate } from './provider-usage-gate'
import { RuntimeTargetUsageReader } from './runtime-target-usage-reader'
import { SelectedAccountRefresh } from './selected-account-refresh'
import { FullUsageCycle } from './service-full-cycle-application'
import { FullCyclePreparation } from './service-full-cycle-preparation'
import { createInactiveClaudeCoord } from './service-inactive-claude-coordination'
import { runMuseUsageCycle, type MuseUsageAccount } from './service-muse-usage-fetch'
import { applyStalePolicy, withFetchingStatus } from './service-result-policy'
import { SharedFetchQueue } from './shared-fetch-queue'
import { CursorSignInRefresh } from './sibling-providers/cursor-sign-in-refresh'
import { createSiblingProviders } from './sibling-providers/sibling-providers'
import { UsageLifecycle } from './usage-lifecycle'
import { UsagePolling } from './usage-polling'
import { UsageReadingHistory } from './usage-reading-history'
import { UsageRefreshPlan } from './usage-refresh-plan'
import { UsageStatePublisher, type AccountStreamUsage } from './usage-state-publisher'
import { readUsageState } from './usage-state-snapshot'
import { UsageWindow } from './usage-window'
import { setStoppedWslUsageReread } from '../../wsl/discovery/wsl-stopped-usage-read'

/** Builds the service's collaborators and hands each one the others it needs. */
export function createRateLimitServiceParts(host: {
  networkProxySettings: () => ClaudeUsageProxySettings | undefined
}) {
  const { networkProxySettings } = host
  const isStopped = (): boolean => lifecycle.stopped
  const readState = (): Promise<AccountStreamUsage> => readUsageState(parts)
  const getState = async (): Promise<RateLimitState> => (await readState()).rateLimits

  const gate = new ProviderUsageGate()
  const credentialWatcher = new CredentialChangeWatcher()
  const coord = createInactiveClaudeCoord()
  const cycles = new FetchCycles()
  const window = new UsageWindow()
  const backoff = new FailureBackoff(credentialWatcher)
  const codex = new CodexUsageAccount(credentialWatcher)
  const muse: MuseUsageAccount = { generation: 0, lastActiveAccountId: undefined }
  const history = new UsageReadingHistory(() => antigravity.accounts.list.length > 0)
  const readings: ActiveReadings = new ActiveReadings(
    history,
    () => publisher.push(),
    (provider) =>
      provider === 'claude'
        ? claude.target.runtime
        : provider === 'codex'
          ? codex.target.runtime
          : undefined
  )
  const publisher: UsageStatePublisher = new UsageStatePublisher({
    window,
    isStopped,
    readings,
    antigravityAccounts: () => antigravity.accounts.list,
    generations: () => ({
      claude: claude.generation,
      codex: codex.generation,
      antigravity: antigravity.accounts.generation,
      muse: muse.generation
    }),
    readState
  })
  const push = (): void => publisher.push()
  const claude = new ClaudeUsageAccount({ gate, readings, credentialWatcher, coord })
  const shared = {
    gate,
    credentialWatcher,
    coord,
    cycles,
    window,
    backoff,
    history,
    readings,
    publisher,
    claude,
    codex,
    muse,
    isStopped,
    push,
    getState,
    networkProxySettings
  }

  const siblings = createSiblingProviders({
    providerUsageGate: gate,
    lastActiveFailureRetryAtByProvider: backoff.lastRetryAt,
    currentState: () => readings.current,
    updateState: (next) => readings.update(next),
    networkProxySettings,
    isProviderUsageEnabled: (provider) => gate.isEnabled(provider),
    providerUsageAbortSignal: (provider) => gate.signal(provider),
    withFetchingStatus,
    applyStalePolicy,
    trackActiveFailureStreak: (...args) => backoff.track(...args),
    trackWatchedProviderSettlement: (...args) => backoff.trackWatched(...args),
    watchHostCredential: (...args) => credentialWatcher.watchHost(...args)
  })
  const antigravity: AntigravityUsage = new AntigravityUsage({
    ...shared,
    isDue: (now) => plan.isDue('antigravity', now),
    onLaneSettled: () => polling.afterLaneSettled()
  })
  const claudeCycle = new ClaudeUsageCycle(shared)
  const codexCycle = new CodexUsageCycle(shared)
  const preparation = new FullCyclePreparation({
    ...shared,
    siblings,
    requeueFull: (...args) => queue.requeueFull(...args)
  })
  const fullCycle = new FullUsageCycle({ ...shared, siblings }, preparation)
  const queue: SharedFetchQueue = new SharedFetchQueue({
    ...shared,
    runners: {
      full: (...args) => fullCycle.run(...args),
      claude: (...args) => claudeCycle.run(...args),
      codex: (...args) => codexCycle.run(...args),
      kimi: (...args) => siblings.kimi.runCycle(...args),
      grok: (...args) => siblings.grok.runCycle(...args),
      cursor: (...args) => siblings.cursor.runCycle(...args),
      copilot: async (...args) => {
        // The extra await publishes this reading before a queued read marks its own as loading.
        await siblings.copilot.runCycle(...args)
      },
      openCodeGo: (...args) => siblings.openCodeGo.runCycle(...args),
      zcode: (...args) => siblings.zcode.runCycle(...args),
      deepSeek: (...args) => siblings.deepSeek.runCycle(...args),
      muse: (signal) => runMuseUsageCycle({ signal, gate, readings, backoff, muse })
    },
    claudeScope: claude.queueScope,
    isWatched: () => polling.isWatched(),
    isMissingKimiDue: () => polling.isWatched() && plan.isDue('kimi', Date.now()),
    onSettled: () => polling.afterLaneSettled()
  })

  const inactiveClaude = new InactiveClaudeUsage({
    ...shared,
    isSharedLaneFetching: () => queue.isFetching
  })
  const inactiveCodex = new InactiveCodexUsage(shared)
  const inactiveCodexReset = new InactiveCodexResetScheduler({
    gate,
    inactiveCodex,
    isStopped
  })
  inactiveCodex.setHooks({
    onChanged: () => inactiveCodexReset.sync(),
    onEvicted: (accountId) => inactiveCodexReset.evictAccount(accountId),
    onPruned: (currentIds) => inactiveCodexReset.pruneAccounts(currentIds),
    onAccountProbed: (accountId, at) => inactiveCodexReset.noteAccountProbed(accountId, at),
    onReadingApplied: (accountId, reading) =>
      inactiveCodexReset.noteAccountReading(accountId, reading)
  })
  const plan = new UsageRefreshPlan({ ...shared, antigravity, queue })
  const polling: UsagePolling = new UsagePolling({ ...shared, antigravity, queue, plan })
  setStoppedWslUsageReread((distro) => polling.rereadAfterWslStart(distro))
  const cursorSignIn = new CursorSignInRefresh({
    fetchCursor: () => queue.fetchForced('cursor'),
    getState,
    isStopped,
    runWithFetchAbortSignal: (cycle) => cycles.run(cycle)
  })
  const accountDeps = { ...shared, inactiveClaude, inactiveCodex, inactiveCodexReset, queue, plan }
  const accountRequests = new AccountUsageRequests(accountDeps)
  const selectedAccounts = new SelectedAccountRefresh(accountDeps)

  const lifecycle: UsageLifecycle = new UsageLifecycle({
    ...accountDeps,
    syncMuseAccountSelection: (activeAccountId, options) =>
      selectedAccounts.syncMuseAccountSelection(activeAccountId, options),
    antigravity,
    polling,
    cursorSignIn
  })

  const parts = {
    ...shared,
    siblings,
    antigravity,
    preparation,
    queue,
    inactiveClaude,
    inactiveCodex,
    inactiveCodexReset,
    polling,
    lifecycle,
    cursorSignIn,
    accountRequests,
    enablement: new ProviderEnablement({
      ...shared,
      antigravity,
      queue,
      plan,
      polling,
      inactiveCodexReset
    }),
    selectedAccounts,
    codexReset: new CodexResetCreditUse(accountDeps),
    liveClaude: new LiveClaudeUsage({ ...shared, inactiveClaude }),
    runtimeTargetUsage: new RuntimeTargetUsageReader({
      providerUsageAbortSignal: (provider) => gate.signal(provider),
      isProviderUsageEnabled: (provider) => gate.isEnabled(provider),
      isClaudeOAuthUsageEnabled: () => claude.isOAuthEnabled(),
      networkProxySettings,
      prepareClaudeAuth: (target) => claude.authResolver?.(target),
      resolveCodexHome: (target) => codex.resolveHome(target)
    })
  }
  return { ...parts, readState }
}
