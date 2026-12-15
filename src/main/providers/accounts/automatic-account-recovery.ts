import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { ManagedDataAccountService } from '../../managed-data-accounts/service'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { UsageReadingEvent } from '../../rate-limits/service/service-readings'
import type { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import {
  clearProviderCooldownKeys,
  liftedCooldownKeysFromReading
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
const WATCHED = new Set([
  'automaticAccountSwitching',
  'accountCooldowns',
  'providerAccountOrder',
  'pausedAccounts'
])

type HostSelect = {
  accountMutationIdle: () => boolean
  selectHostAccountIfIdle: (
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
}
export type AutomaticAccountRecoveryDeps = {
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  onSettingsChanged?: (l: (u: Readonly<Record<string, unknown>>) => void) => () => void
  subscribeUsageEvents?: (l: (e: UsageReadingEvent) => void) => () => void
  rateLimits: () => Pick<RateLimitService, 'cachedAccountUsage'> | null
  hostAccountSelection: (p: OrderedAccountProvider) => HostSelect | null | undefined
  launchEnv: (p: OrderedAccountProvider, s: AccountSwitchSettings) => NodeJS.ProcessEnv
  hostLaunchHome: (p: OrderedAccountProvider) => Promise<AgentSessionAccountHome | null>
  onAutomaticClaudeAccountSelected?: () => void
  agy?: {
    ready: () => boolean | Promise<boolean>
    runtime: Parameters<typeof applyAntigravityAccountSelection>[0]
    launchEnv: (s: AccountSwitchSettings) => Promise<NodeJS.ProcessEnv>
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

/** Returns host selection to the highest usable account when a cooldown expires or is lifted. */
export class AutomaticAccountRecoveryCoordinator {
  private readonly now: () => number
  private readonly setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  private readonly disposers: (() => void)[]
  private readonly inFlight = new Set<RecoveryProvider>()
  private readonly pendingRecheck = new Set<RecoveryProvider>()
  private timer: { cancel: () => void; dueAt: number } | null = null
  private disposed = false
  private rescheduling = false
  private needsReschedule = false

  constructor(private readonly deps: AutomaticAccountRecoveryDeps) {
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? defaultSetTimer
    const u1 = deps.onSettingsChanged?.(
      (u) => Object.keys(u).some((k) => WATCHED.has(k)) && this.reschedule()
    )
    const u2 = deps.subscribeUsageEvents?.((e) => this.handleUsageEvent(e))
    this.disposers = [u1, u2].filter((fn): fn is () => void => Boolean(fn))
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
    const p = event.kind === 'resetCredit' ? event.provider : event.limits.provider
    if (this.disposed || (p !== 'claude' && p !== 'codex' && p !== 'antigravity')) {
      return
    }
    const keys =
      event.kind === 'resetCredit'
        ? [event.accountKey]
        : liftedCooldownKeysFromReading(
            event.limits,
            event.explicitAccountKey,
            this.deps.settings().accountCooldowns?.[p],
            this.now()
          )
    const patch = keys.length ? clearProviderCooldownKeys(this.deps.settings(), p, keys) : null
    if (patch) {
      this.deps.saveState(patch)
    }
    if (keys.length && this.deps.settings().automaticAccountSwitching === true) {
      this.triggerRecovery(p)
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
        const now = this.now()
        for (const p of !this.disposed && this.deps.settings().automaticAccountSwitching === true
          ? PROVIDERS
          : []) {
          const expired = Object.entries(this.deps.settings().accountCooldowns?.[p] ?? {})
            .filter(([, u]) => !Number.isFinite(u) || u <= now)
            .map(([k]) => k)
          const patch = clearProviderCooldownKeys(this.deps.settings(), p, expired)
          if (patch) {
            this.deps.saveState(patch)
            this.triggerRecovery(p)
          }
        }
        const latest = this.deps.settings()
        const dues =
          !this.disposed && latest.automaticAccountSwitching === true
            ? PROVIDERS.flatMap((p) => Object.values(latest.accountCooldowns?.[p] ?? {})).filter(
                (u) => Number.isFinite(u) && u > now
              )
            : []
        const minDue = dues.length ? Math.min(...dues) : null
        if (minDue === null) {
          this.timer?.cancel()
          this.timer = null
        } else if (this.timer?.dueAt !== minDue) {
          this.timer?.cancel()
          this.timer = {
            dueAt: minDue,
            cancel: this.setTimer(
              () => {
                if (this.timer?.dueAt === minDue) {
                  this.timer = null
                }
                this.reschedule()
              },
              Math.min(MAX_TIMEOUT_MS, Math.max(1, minDue - this.now()))
            ).cancel
          }
        }
      } while (this.needsReschedule && !this.disposed)
    } finally {
      this.rescheduling = false
    }
  }

  private triggerRecovery(p: RecoveryProvider): void {
    if (this.disposed || this.inFlight.has(p)) {
      if (!this.disposed) {
        this.pendingRecheck.add(p)
      }
      return
    }
    this.inFlight.add(p)
    const run =
      p === 'claude' || p === 'codex'
        ? recoverManagedHostAccount(p, this.deps, this.now)
        : p === 'antigravity'
          ? recoverAntigravityHostAccount(this.deps, this.now)
          : recoverOpenCodeHostAccount(this.deps, this.now)
    void run
      .catch((error: unknown) =>
        console.warn('[accounts] host account recovery failed', { provider: p, error })
      )
      .finally(() => {
        this.inFlight.delete(p)
        if (!this.disposed && this.pendingRecheck.delete(p)) {
          this.triggerRecovery(p)
        }
      })
  }
}
