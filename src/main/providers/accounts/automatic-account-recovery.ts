import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '../../../shared/agent-accounts/automatic-switch-providers'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { ManagedDataAccountService } from '../../managed-data-accounts/service'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { UsageReadingEvent } from '../../rate-limits/service/service-readings'
import type { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import * as cooldown from './automatic-account-cooldown-recovery'
import * as recovery from './automatic-account-recovery-providers'
import type { AccountSwitchSettings, AccountSwitchStatePatch } from './automatic-account-switch'

export type RecoveryProvider = 'claude' | 'codex' | 'antigravity' | 'opencode'
const MAX_TIMEOUT_MS = 2_147_483_647
const WATCHED = new Set([
  'automaticAccountSwitching',
  'accountCooldowns',
  'providerAccountOrder',
  'pausedAccounts'
])

type HostSelect = {
  whenAccountMutationIdle: () => Promise<void>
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
  managedDataService: () => Pick<ManagedDataAccountService, 'recoverOpenCode'>
  setTimer?: (run: () => void, delayMs: number) => { cancel: () => void }
  now?: () => number
}

const defaultSetTimer = (run: () => void, delayMs: number) => {
  const t = setTimeout(run, delayMs)
  t.unref?.()
  return { cancel: () => clearTimeout(t) }
}

/** Returns host selection to the highest usable account when a cooldown expires or is lifted. */
export class AutomaticAccountRecoveryCoordinator {
  private readonly now: () => number
  private readonly setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  private readonly disposers: (() => void)[]
  private readonly inFlight = new Set<RecoveryProvider>()
  private readonly pendingRecheck = new Map<RecoveryProvider, () => boolean>()
  private generation = 0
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
    const settings = this.deps.settings()
    const until = settings.accountCooldowns?.[p]
    const { liftedCooldownKeysFromReading } = cooldown
    const keys =
      event.kind === 'resetCredit'
        ? [event.accountKey]
        : liftedCooldownKeysFromReading(event.limits, event.explicitAccountKey, until, this.now())
    const patch = keys.length ? cooldown.clearProviderCooldownKeys(settings, p, keys) : null
    if (patch) {
      this.deps.saveState(patch)
    }
    this.reschedule()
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
        const enabled = !this.disposed && this.deps.settings().automaticAccountSwitching === true
        if (!enabled) {
          this.generation++
          this.pendingRecheck.clear()
        }
        for (const p of enabled ? AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS : []) {
          const expired = Object.entries(this.deps.settings().accountCooldowns?.[p] ?? {})
            .filter(([, u]) => !Number.isFinite(u) || u <= now)
            .map(([k]) => k)
          const patch = cooldown.clearProviderCooldownKeys(this.deps.settings(), p, expired)
          if (patch) {
            this.deps.saveState(patch)
            if (p !== 'devin') {
              this.triggerRecovery(p)
            }
          }
        }
        const latest = this.deps.settings()
        const dues =
          !this.disposed && latest.automaticAccountSwitching === true
            ? AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.flatMap((p) =>
                Object.values(latest.accountCooldowns?.[p] ?? {})
              ).filter((u) => Number.isFinite(u) && u > now)
            : []
        const minDue = dues.length ? Math.min(...dues) : null
        if (minDue === null) {
          this.timer?.cancel()
          this.timer = null
        } else if (this.timer?.dueAt !== minDue) {
          this.timer?.cancel()
          const delay = Math.min(MAX_TIMEOUT_MS, Math.max(1, minDue - this.now()))
          const { cancel } = this.setTimer(() => {
            if (this.timer?.dueAt === minDue) {
              this.timer = null
            }
            this.reschedule()
          }, delay)
          this.timer = { dueAt: minDue, cancel }
        }
      } while (this.needsReschedule && !this.disposed)
    } finally {
      this.rescheduling = false
    }
  }

  private triggerRecovery(p: RecoveryProvider): void {
    const generation = this.generation
    const floor = this.deps.settings().automaticAccountSwitchFloors?.[p]
    const current = () =>
      !this.disposed &&
      this.generation === generation &&
      this.deps.settings().automaticAccountSwitching === true &&
      this.deps.settings().automaticAccountSwitchFloors?.[p] === floor
    if (!current() || this.inFlight.has(p)) {
      if (current()) {
        this.pendingRecheck.set(p, current)
      }
      return
    }
    this.inFlight.add(p)
    const run =
      p === 'claude' || p === 'codex'
        ? recovery.recoverManagedHostAccount(p, this.deps, this.now, current)
        : p === 'antigravity'
          ? recovery.recoverAntigravityHostAccount(this.deps, this.now)
          : recovery.recoverOpenCodeHostAccount(this.deps, this.now, current)
    void run
      .catch((error: unknown) =>
        console.warn('[accounts] host account recovery failed', { provider: p, error })
      )
      .finally(() => {
        this.inFlight.delete(p)
        const pending = this.pendingRecheck.get(p)
        this.pendingRecheck.delete(p)
        if (pending?.()) {
          this.triggerRecovery(p)
        }
      })
  }
}
