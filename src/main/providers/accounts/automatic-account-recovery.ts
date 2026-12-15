import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { ManagedDataAccountService } from '../../managed-data-accounts/service'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { UsageReadingEvent } from '../../rate-limits/service/service-readings'
import type { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import {
  clearProviderCooldownKeys,
  liftedCooldownKeysFromReading,
  pruneExpiredProviderCooldowns
} from './automatic-account-cooldown-recovery'
import {
  recoverAntigravityHostAccount,
  recoverManagedHostAccount,
  recoverOpenCodeHostAccount
} from './automatic-account-recovery-providers'
import type { AccountSwitchSettings, AccountSwitchStatePatch } from './automatic-account-switch'

export type RecoveryProvider = 'claude' | 'codex' | 'antigravity' | 'opencode'
const PROVIDERS: readonly RecoveryProvider[] = ['claude', 'codex', 'antigravity', 'opencode']
const MAX_TIMEOUT_MS = 2_147_483_647
const WATCHED = [
  'automaticAccountSwitching',
  'accountCooldowns',
  'providerAccountOrder',
  'pausedAccounts'
] as const

export type AutomaticAccountRecoveryDeps = {
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  onSettingsChanged?: (listener: (updates: Readonly<Record<string, unknown>>) => void) => () => void
  subscribeUsageEvents?: (listener: (event: UsageReadingEvent) => void) => () => void
  rateLimits: () => Pick<RateLimitService, 'cachedAccountUsage'> | null
  hostAccountSelection: (provider: OrderedAccountProvider) =>
    | {
        accountMutationIdle: () => boolean
        selectHostAccountIfIdle: (
          id: string,
          beforeCommit: (stillIdle: () => boolean) => void
        ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
      }
    | null
    | undefined
  launchEnv: (
    provider: OrderedAccountProvider,
    settings: AccountSwitchSettings
  ) => NodeJS.ProcessEnv
  hostLaunchHome: (provider: OrderedAccountProvider) => Promise<AgentSessionAccountHome | null>
  onAutomaticClaudeAccountSelected?: () => void
  agy?: {
    ready: () => boolean | Promise<boolean>
    runtime: Parameters<typeof applyAntigravityAccountSelection>[0]
    launchEnv: (settings: AccountSwitchSettings) => Promise<NodeJS.ProcessEnv>
  }
  managedDataService: () => Pick<ManagedDataAccountService, 'list' | 'select'>
  setTimer?: (run: () => void, delayMs: number) => { cancel: () => void }
  now?: () => number
}

const defaultSetTimer = (run: () => void, delayMs: number) => {
  const t = setTimeout(run, Math.min(MAX_TIMEOUT_MS, Math.max(1, delayMs)))
  t.unref?.()
  return { cancel: () => clearTimeout(t) }
}

/** Returns host selection to the highest usable account when a cooldown expires or is lifted
 *  by a fresh reset reading/credit, without restarting or moving running sessions. */
export class AutomaticAccountRecoveryCoordinator {
  private readonly now: () => number
  private readonly setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  private readonly disposers: (() => void)[] = []
  private readonly inFlight = new Set<RecoveryProvider>()
  private readonly pendingRecheck = new Set<RecoveryProvider>()
  private timer: { cancel: () => void; dueAt: number } | null = null
  private disposed = false
  private rescheduling = false
  private needsReschedule = false

  constructor(private readonly deps: AutomaticAccountRecoveryDeps) {
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? defaultSetTimer
    this.disposers.push(
      ...[
        deps.onSettingsChanged?.((u) => WATCHED.some((k) => k in u) && this.reschedule()),
        deps.subscribeUsageEvents?.((e) => this.handleUsageEvent(e))
      ].filter((fn): fn is () => void => Boolean(fn))
    )
    this.reschedule()
  }

  dispose(): void {
    this.disposed = true
    this.timer?.cancel()
    this.timer = null
    this.pendingRecheck.clear()
    this.disposers.splice(0).forEach((fn) => fn())
  }

  handleUsageEvent(event: UsageReadingEvent): void {
    if (this.disposed) {
      return
    }
    if (event.kind === 'resetCredit') {
      this.clearAndRecover(event.provider, [event.accountKey])
      return
    }
    const p = event.limits.provider
    const lifted =
      p === 'claude' || p === 'codex' || p === 'antigravity'
        ? liftedCooldownKeysFromReading(
            event.limits,
            event.explicitAccountKey,
            this.deps.settings().accountCooldowns?.[p],
            this.now()
          )
        : []
    if (lifted.length && (p === 'claude' || p === 'codex' || p === 'antigravity')) {
      this.clearAndRecover(p, lifted)
    }
  }

  reschedule(): void {
    if (this.rescheduling) {
      this.needsReschedule = true
      return
    }
    this.rescheduling = true
    try {
      do {
        this.needsReschedule = false
        this.runReschedulePass()
      } while (this.needsReschedule && !this.disposed)
    } finally {
      this.rescheduling = false
    }
  }

  private runReschedulePass(): void {
    if (this.disposed || this.deps.settings().automaticAccountSwitching !== true) {
      this.timer?.cancel()
      this.timer = null
      return
    }
    const now = this.now()
    for (const p of PROVIDERS) {
      const patch = pruneExpiredProviderCooldowns(this.deps.settings(), p, now)
      if (patch) {
        this.deps.saveState(patch)
        this.triggerRecovery(p)
      }
    }
    const latest = this.deps.settings()
    if (this.disposed || latest.automaticAccountSwitching !== true) {
      this.timer?.cancel()
      this.timer = null
      return
    }
    let minDue: number | null = null
    for (const p of PROVIDERS) {
      for (const until of Object.values(latest.accountCooldowns?.[p] ?? {})) {
        if (Number.isFinite(until) && until > now && (minDue === null || until < minDue)) {
          minDue = until
        }
      }
    }
    if (minDue === null) {
      this.timer?.cancel()
      this.timer = null
      return
    }
    if (this.timer?.dueAt !== minDue) {
      this.timer?.cancel()
      const dueAt = minDue
      this.timer = {
        dueAt,
        cancel: this.setTimer(
          () => {
            if (this.timer?.dueAt === dueAt) {
              this.timer = null
            }
            this.reschedule()
          },
          Math.min(MAX_TIMEOUT_MS, Math.max(1, minDue - this.now()))
        ).cancel
      }
    }
  }

  private clearAndRecover(provider: RecoveryProvider, keys: readonly string[]): void {
    const patch = clearProviderCooldownKeys(this.deps.settings(), provider, keys)
    if (patch) {
      this.deps.saveState(patch)
    }
    if (this.deps.settings().automaticAccountSwitching === true) {
      this.triggerRecovery(provider)
    }
  }

  private triggerRecovery(provider: RecoveryProvider): void {
    if (this.disposed) {
      return
    }
    if (this.inFlight.has(provider)) {
      this.pendingRecheck.add(provider)
      return
    }
    this.inFlight.add(provider)
    const run =
      provider === 'claude' || provider === 'codex'
        ? recoverManagedHostAccount(provider, this.deps, this.now)
        : provider === 'antigravity'
          ? recoverAntigravityHostAccount(this.deps, this.now)
          : recoverOpenCodeHostAccount(this.deps, this.now)
    void run
      .catch((error: unknown) =>
        console.warn('[accounts] host account recovery failed', { provider, error })
      )
      .finally(() => {
        this.inFlight.delete(provider)
        if (!this.disposed && this.pendingRecheck.delete(provider)) {
          this.triggerRecovery(provider)
        }
      })
  }
}
