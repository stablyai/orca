import type {
  AccountSwitchVerdict,
  UsageLimitSweepDeps
} from './structured-agent-session-host-background'
import {
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  publishScheduledUsageLimits,
  resolveUsageLimitReadState,
  retainUsageLimitShown,
  runUsageLimitContinueSweep,
  subscribeUsageLimitSettings,
  updateUsageLimitCancel
} from './structured-agent-session-usage-limit-sweep'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import {
  AutomaticSwitchLimitReachedDeduper,
  noteChatUsageLimitReached
} from '../../../telemetry/automatic-account-switch-limit-telemetry'
import { UsageLimitProviderTracker } from './structured-agent-session-usage-limit-providers'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { wakeMovedUsageLimitSessions } from './structured-agent-session-usage-limit-account-cache'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { UsageLimitHeldWakes } from './structured-agent-session-usage-limit-pass'
import { isSignedOutContinueAllowed } from '../../../providers/accounts/automatic-switch-onward'
import type {
  UsageLimitContinueSendCut as Cut,
  UsageLimitTrackedAttempt as Attempt
} from './structured-agent-session-usage-limit-send'
import {
  activeUsageLimitCut,
  isUsageLimitCutStillBlocked,
  openUsageLimitChats,
  readCleanupUsageLimitWaitForController as cleanupWait,
  readUsageLimitCutDispositionForController,
  usageLimitCutContinuable,
  type UsageLimitCutDisposition
} from './structured-agent-session-usage-limit-disposition'

export { readSavedUsageLimitCut } from './structured-agent-session-usage-limit-chain'

/** Scheduling is derived from the current cut; only a person's cancellation survives restart. */
export class StructuredAgentSessionUsageLimitContinue {
  private timer: ReturnType<typeof setInterval> | undefined
  private stopSettings: (() => void) | undefined
  private stopAccounts?: () => void
  private waitingWakes = 0
  private wakeChain: Promise<unknown> = Promise.resolve()
  private discardReruns = 0
  private disposed = false
  private readonly attempts = new Map<string, Attempt>()
  private readonly cancelling = new Set<string>()
  private readonly holds: UsageLimitAccountHolds
  private readonly cold: UsageLimitColdCuts
  private shown = new Set<string>()
  private readonly limitedProviders: UsageLimitProviderTracker
  private readonly wakes: UsageLimitHeldWakes
  private readonly limitReached = new AutomaticSwitchLimitReachedDeduper()
  private readonly startedAt: number
  private readonly told = new Set<(sessionId?: string) => void>()

  recoverUnopenedRoots = (ids?: readonly string[]) =>
    this.deps.unopenedRoots?.recoverNow(ids) ?? Promise.resolve()

  /** A chat's (or, with none named, every chat's) continue may have ended without a status publish:
   *  the setting turned, or the chat closed. */
  onDispositionChange(listener: (sessionId?: string) => void): () => void {
    this.told.add(listener)
    return () => this.told.delete(listener)
  }

  constructor(private readonly deps: UsageLimitSweepDeps) {
    this.startedAt = deps.now()
    this.holds = new UsageLimitAccountHolds(deps.agentHasOpenWork, deps.accountSwitch?.wasSwitched)
    const switchReset = (id: string, cut: HostUsageLimitCut) => this.holds.withSwitchReset(id, cut)
    this.cold = new UsageLimitColdCuts({ ...deps, logger: deps.host.logger, switchReset })
    this.limitedProviders = new UsageLimitProviderTracker(
      deps.host.usageLimitAutoContinue?.setUsageLimitedProviders
    )
    this.wakes = new UsageLimitHeldWakes({
      deps,
      cold: this.cold,
      limitedProviders: this.limitedProviders,
      attempts: this.attempts,
      retainShown: (visible) => this.retainShown(visible),
      canRun: () => !this.disposed && this.waitingWakes === 0,
      runScoped: (ids) => this.runPass(ids)
    })
    deps.accountSwitch?.bind({
      running: () => !this.disposed,
      cancelling: (id, cut) => this.cancelling.has(JSON.stringify([id, identity(cut)])),
      readCut: (id) =>
        this.cold.readForSweep(id).then((c) => (c === 'unreadable' ? null : this.activeCut(id, c))),
      onHold: (sessionId) => !this.disposed && this.wakes.wakeForHold(sessionId)
    })
  }

  start(): void {
    // Seeded, so a chat closed before the first sweep is still told closed.
    this.shown = new Set(openUsageLimitChats(this.deps.host.store))
    this.deps.unopenedRoots?.schedule()
    this.timer = setInterval(() => void this.wakes.onExpiryTick(), 10_000)
    this.timer.unref?.()
    // Account changes wake only held chats instead of sweeping every open chat.
    this.stopAccounts = this.deps.host.usageLimitAutoContinue?.subscribeAccounts?.(
      (p) => !this.disposed && this.wakes.wakeHeld(p)
    )
    this.stopSettings = subscribeUsageLimitSettings({
      subscribe: this.deps.host.usageLimitAutoContinue?.subscribe,
      enabled: this.enabled,
      switchingOn: this.switchingOn,
      onEnabledChanged: () => this.told.forEach((listener) => listener()),
      onDisabled: () => !this.disposed && this.wakes.wakeHeld(),
      onPublish: () =>
        void this.publishScheduled(this.wakes.heldIds()).catch((error: unknown) =>
          this.warn('publishing usage-limit schedules failed', error)
        ),
      onMaybeAccountsChanged: () => !this.disposed && this.wakes.wakeHeldOnAccountChange()
    })
  }

  private warn = (message: string, error: unknown): void =>
    void this.deps.host.logger.warn(message, { scope: 'usage-limit-continue', error })

  private enabled = (): boolean => this.deps.host.usageLimitAutoContinue?.isEnabled() === true
  private switchingOn = (): boolean =>
    this.deps.host.usageLimitAutoContinue?.isAutomaticAccountSwitchingOn?.() === true
  private activeCut = (id: string, read: HostUsageLimitCut | null) =>
    activeUsageLimitCut(this.deps.host.store.getRecord(id), read)
  private publishScheduled = (ids?: Iterable<string>): Promise<void> =>
    publishScheduledUsageLimits(this.deps, this.cold, this.activeCut, ids)

  dispose(): void {
    this.disposed = true
    clearInterval(this.timer)
    this.stopSettings?.()
    this.stopAccounts?.()
    this.deps.unopenedRoots?.dispose()
    ;[
      this.wakes,
      this.limitedProviders,
      this.limitReached,
      this.cold,
      this.attempts,
      this.holds,
      this.deps.accountSwitch
    ].forEach((c) => c?.clear())
  }

  private noteLimitReached = (id: string, read: HostUsageLimitCut | null): void => {
    if (!this.disposed && read && !read.signedOut && (read.turnEndedAt ?? -1) >= this.startedAt) {
      noteChatUsageLimitReached(
        this.limitReached,
        id,
        read.turnItemId,
        this.deps.host.store,
        this.switchingOn()
      )
    }
  }

  private noteLimitedCut = (id: string, read: HostUsageLimitCut | null): void => {
    if (!this.disposed) {
      const blocked =
        read !== null &&
        !read.signedOut &&
        isUsageLimitCutStillBlocked(id, read, this.holds, this.deps.now())
      this.limitedProviders.noteCut(id, blocked, this.deps.host.store, read !== null)
    }
  }

  /** An opened chat reads its cut from the loaded journal; its hold stays until it is hidden. */
  forget = (id: string): void => this.cold.forget(id)

  /** Drops what the sweep keeps for chats no longer open. */
  private retainShown(visible: readonly string[]): void {
    this.shown = retainUsageLimitShown({
      visible,
      prevShown: this.shown,
      told: this.told,
      attempts: this.attempts,
      retainables: [this.limitedProviders, this.cold, this.holds, this.deps.accountSwitch]
    })
  }

  readState = (
    id: string,
    read: HostUsageLimitCut | null
  ): AgentSessionStatusSummary['usageLimitContinue'] => {
    const active = this.activeCut(id, read)
    this.noteLimitReached(id, active)
    this.noteLimitedCut(id, active)
    return resolveUsageLimitReadState({ ...this.sweepBase(), id, active })
  }

  isSessionCachedOrLoaded = (id: string): boolean => this.deps.sessions.has(id) || this.cold.has(id)
  private core = () => [this.deps, this.cold, this.holds, this.attempts] as const
  readCleanupUsageLimitWait = (id: string, options?: { signal?: AbortSignal }) =>
    cleanupWait(id, options, ...this.core(), this.readState, this.eligible)

  switchHoldsEnd = (id: string, cut: HostUsageLimitCut | null | undefined) =>
    this.deps.accountSwitch?.holdsEnd(id, this.activeCut(id, cut ?? null)) ?? false

  exhaustionReason = (id: string, cut: HostUsageLimitCut) =>
    this.deps.accountSwitch?.exhaustionReason(id, cut)
  awaitLimitSwitch = (id: string, turnItemId: string): Promise<AccountSwitchVerdict | null> =>
    this.deps.accountSwitch?.awaitSwitch(id, turnItemId) ?? Promise.resolve(null)

  /** See usageLimitCutDisposition; the cut read as the journal stands now. */
  disposition = (id: string, turnItemId: string): Promise<UsageLimitCutDisposition> =>
    readUsageLimitCutDispositionForController(id, turnItemId, ...this.core(), this.enabled)

  private eligible = (id: string, cut: HostUsageLimitCut): cut is Cut =>
    this.continuable(id, cut) && this.holds.schedulable(id, cut, this.deps.now())

  private continuable = (id: string, cut: HostUsageLimitCut): boolean =>
    !this.disposed &&
    usageLimitCutContinuable(this.deps.host, id, cut) &&
    isSignedOutContinueAllowed(this.deps.host, id, cut)

  private updateCancel = (
    input: { sessionId: string; turnItemId: string; resetsAt: number },
    write: (id: string, cut: { turnItemId: string; resetsAt: number }) => Promise<unknown>,
    allowSwitch = false
  ): Promise<void> =>
    updateUsageLimitCancel({
      ...this.sweepBase(),
      input,
      write,
      allowSwitch,
      onChanged: (id) => !this.disposed && this.wakes.wakeForHold(id)
    })

  cancel = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> => {
    const key = JSON.stringify([input.sessionId, identity(input)])
    this.cancelling.add(key)
    return this.updateCancel(input, this.deps.host.store.cancelUsageLimitContinue).finally(() =>
      this.cancelling.delete(key)
    )
  }

  resume = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> =>
    this.updateCancel(input, this.deps.host.store.clearUsageLimitContinueCancel, true)

  tick = (): Promise<void> => this.runPass().then(() => undefined)

  /** Narrow entry point for manual account-switch handlers: wakes only the named usage-limited
   *  chats after the user approves moving them to the new usable account. */
  wakeMovedSessions = (sessionIds: readonly string[]): Promise<readonly string[]> => {
    const next = this.wakeChain.then(() =>
      wakeMovedUsageLimitSessions({
        ...this.sweepBase(),
        sessionIds,
        isDisposed: () => this.disposed,
        activePass: () => this.wakes.activeOverlap(sessionIds),
        runScopedPass: (ids, c) => this.runPass(ids, c, false),
        setWaiting: (d) =>
          void ((this.waitingWakes += d) === 0 && d < 0 && this.wakes.flushPending())
      })
    )
    return ((this.wakeChain = next.catch(() => {})), next)
  }

  private async runPass(
    scopedIds?: ReadonlySet<string>,
    continued?: Set<string>,
    chainFollowUp = true
  ): Promise<boolean> {
    if (this.disposed || (!scopedIds && this.waitingWakes > 0)) {
      return false
    }
    const visible = scopedIds ? null : openUsageLimitChats(this.deps.host.store)
    if (visible) {
      this.deps.unopenedRoots?.schedule(visible)
      await this.wakes.discoverCold(visible)
      if (this.disposed) {
        return false
      }
    }
    const claimed = this.wakes.claim(scopedIds ?? visible ?? [], chainFollowUp)
    if (claimed.length === 0) {
      return false
    }
    const pass = (async (resetHoldCaches: boolean) => {
      try {
        const result = await runUsageLimitContinueSweep({
          ...this.sweepBase(),
          candidates: claimed,
          scopedIds: new Set(claimed),
          publishAll: !scopedIds,
          resetHoldCaches,
          inFlightSends: this.wakes.inFlightSends,
          onContinued: continued ? (id) => continued.add(id) : undefined,
          onDeferredSwitchWake: (ids) => ids.forEach((id) => this.wakes.wakeForHold(id))
        })
        const rerun = result.discardedIds.length > 0 && this.discardReruns < 2
        this.discardReruns = rerun ? this.discardReruns + 1 : 0
        if (chainFollowUp) {
          this.wakes.queueFollowUp(claimed, result, rerun)
        }
        return result.discardedIds.length > 0
      } catch (error) {
        this.warn(`usage-limit ${scopedIds ? 'held-chat' : 'continue'} sweep failed`, error)
        return false
      } finally {
        claimed.forEach(
          (id) => this.wakes.sessionPasses.get(id) === pass && this.wakes.sessionPasses.delete(id)
        )
      }
    })(this.wakes.sessionPasses.size === 0)
    claimed.forEach((id) => this.wakes.sessionPasses.set(id, pass))
    const discarded = await pass
    if (chainFollowUp && this.waitingWakes === 0) {
      await this.wakes.flushPending()
    }
    return discarded
  }

  private sweepBase = () => ({
    deps: this.deps,
    holds: this.holds,
    cold: this.cold,
    attempts: this.attempts,
    activeCut: this.activeCut,
    noteLimitReached: this.noteLimitReached,
    noteLimitedCut: this.noteLimitedCut,
    continuable: this.continuable,
    eligible: this.eligible,
    publishScheduled: this.publishScheduled
  })
}
