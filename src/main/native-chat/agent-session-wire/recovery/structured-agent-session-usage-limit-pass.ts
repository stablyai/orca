import type { runUsageLimitContinueSweep } from './structured-agent-session-usage-limit-sweep'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { openUsageLimitChats } from './structured-agent-session-usage-limit-disposition'
import type { UsageLimitProviderTracker } from './structured-agent-session-usage-limit-providers'
import type { UsageLimitTrackedAttempt as Attempt } from './structured-agent-session-usage-limit-send'

const ACCOUNT_SETTINGS_KEYS = new Set([
  'activeClaudeManagedAccountId',
  'activeClaudeManagedAccountIdsByRuntime',
  'claudeManagedAccounts',
  'activeCodexManagedAccountId',
  'activeCodexManagedAccountIdsByRuntime',
  'codexManagedAccounts',
  'accountCooldowns',
  'automaticAccountSwitchFloors',
  'providerAccountOrder',
  'pausedAccounts',
  'antigravityChatAuth'
])

export const hasAccountSettingsChange = (updates?: Record<string, unknown>): boolean =>
  !updates || Object.keys(updates).some((key) => ACCOUNT_SETTINGS_KEYS.has(key))

export function subscribeUsageLimitSettings(args: {
  subscribe: ((listener: (updates?: Record<string, unknown>) => void) => () => void) | undefined
  enabled: () => boolean
  switchingOn: () => boolean
  onEnabledChanged: () => void
  onDisabled: () => void
  onPublish: () => void
  onMaybeAccountsChanged?: () => void
}): (() => void) | undefined {
  let prev = `${args.enabled()}:${args.switchingOn()}`
  return args.subscribe?.((updates) => {
    const enabled = args.enabled()
    const switching = args.switchingOn()
    const next = `${enabled}:${switching}`
    if (next !== prev) {
      if (prev.startsWith('true:') !== enabled) {
        args.onEnabledChanged()
      }
      prev = next
      if (!enabled || !switching) {
        args.onDisabled()
      }
      args.onPublish()
    } else if (hasAccountSettingsChange(updates)) {
      args.onMaybeAccountsChanged?.()
    }
  })
}

/** Tracks held usage-limited chats and wakes only those sessions on account changes or expiry. */
export class UsageLimitHeldWakes {
  readonly sessionPasses = new Map<string, Promise<boolean>>()
  readonly inFlightSends = new Set<string>()
  private readonly witnesses = new Map<string, string>()
  private readonly pendingHoldIds = new Set<string>()
  private coldDiscovery: Promise<void> | undefined
  private holdWakeScheduled = false

  constructor(
    private readonly ctx: {
      deps: UsageLimitSweepDeps
      cold: UsageLimitColdCuts
      limitedProviders: UsageLimitProviderTracker
      attempts: Map<string, Attempt>
      retainShown: (visible: readonly string[]) => void
      canRun: () => boolean
      runScoped: (ids: ReadonlySet<string>) => Promise<boolean>
    }
  ) {
    if (ctx.deps.unopenedRoots) {
      ctx.deps.unopenedRoots.onRecovered = (id) => {
        ctx.cold.forget(id)
        void ctx.cold.readUnread([id]).then(() => this.wakeForHold(id))
      }
    }
  }

  clear = (): void =>
    [this.inFlightSends, this.sessionPasses, this.witnesses, this.pendingHoldIds].forEach((c) =>
      c.clear()
    )

  activeOverlap = (ids: readonly string[]): Promise<boolean> | undefined => {
    const overlap = ids.flatMap((id) =>
      this.sessionPasses.has(id) ? [this.sessionPasses.get(id)!] : []
    )
    return overlap.length > 0 ? Promise.all(overlap).then(() => false) : undefined
  }

  private isBusy = (id: string): boolean => this.sessionPasses.has(id) || this.inFlightSends.has(id)
  claim = (ids: Iterable<string>, queueBusy: boolean): string[] =>
    [...ids].filter((id) => !this.isBusy(id) || (queueBusy && this.pendingHoldIds.add(id), false))

  queueFollowUp(
    claimed: readonly string[],
    result: Awaited<ReturnType<typeof runUsageLimitContinueSweep>>,
    rerun: boolean
  ): void {
    if (result.movedAny) {
      const held = this.heldIds()
      result.movedProviders.forEach((p) =>
        this.heldIds(p).forEach((id) => this.pendingHoldIds.add(id))
      )
      claimed.forEach((id) => held.has(id) && this.pendingHoldIds.add(id))
    }
    void (rerun && result.discardedIds.forEach((id) => this.pendingHoldIds.add(id)))
  }

  heldIds(provider?: string): Set<string> {
    const { deps, limitedProviders, attempts } = this.ctx
    const ids = limitedProviders.heldSessionIds(provider)
    deps.accountSwitch?.pendingSessionIds(provider).forEach((id) => ids.add(id))
    attempts.forEach(
      (_, id) =>
        (provider === undefined || deps.host.store.getRecord(id)?.provider === provider) &&
        ids.add(id)
    )
    return ids
  }

  wakeHeld = (provider?: string): void =>
    this.heldIds(provider).forEach((id) => this.wakeForHold(id))

  wakeHeldOnAccountChange(): void {
    const { deps, limitedProviders } = this.ctx
    const providers = limitedProviders.heldProviders()
    for (const id of deps.accountSwitch?.pendingSessionIds() ?? []) {
      const p = deps.host.store.getRecord(id)?.provider
      void (p && providers.add(p))
    }
    const auto = deps.host.usageLimitAutoContinue
    const now = deps.now()
    providers.forEach((provider) => {
      const adapter = auto?.automaticSwitchAdapters?.get(provider)
      const witness = adapter
        ? `${adapter.after()}|${adapter.stateKey(now)}`
        : auto?.accountWitness?.(provider)
      if (witness === undefined || this.witnesses.get(provider) !== witness) {
        void (witness !== undefined && this.witnesses.set(provider, witness))
        this.wakeHeld(provider)
      }
    })
  }

  discoverCold = (visible: readonly string[]): Promise<void> => {
    this.ctx.retainShown(visible)
    const run = (this.coldDiscovery ??= this.ctx.cold
      .readUnread(visible)
      .finally(() => this.coldDiscovery === run && (this.coldDiscovery = undefined)))
    return run
  }

  async onExpiryTick(): Promise<void> {
    const { deps, cold, runScoped } = this.ctx
    if (deps.unopenedRoots?.retryNeeded) {
      deps.unopenedRoots.schedule()
    }
    if (!this.ctx.canRun()) {
      return
    }
    const visible = openUsageLimitChats(deps.host.store)
    await this.discoverCold(visible)
    if (!this.ctx.canRun()) {
      return
    }
    const ids = this.heldIds()
    cold.cutIds().forEach((id) => ids.add(id))
    await (ids.size > 0 ? runScoped(ids) : undefined)
  }

  wakeForHold = (sessionId: string): void => {
    this.pendingHoldIds.add(sessionId)
    if (!this.holdWakeScheduled) {
      this.holdWakeScheduled = true
      queueMicrotask(() => {
        this.holdWakeScheduled = false
        void (this.ctx.canRun() && this.flushPending())
      })
    }
  }

  async flushPending(): Promise<void> {
    const ready = this.ctx.canRun()
      ? new Set([...this.pendingHoldIds].filter((id) => !this.isBusy(id)))
      : undefined
    if (ready?.size) {
      ready.forEach((id) => this.pendingHoldIds.delete(id))
      await this.ctx.runScoped(ready)
    }
  }
}
