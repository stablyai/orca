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
import { isSignedOutContinueAllowed } from '../../../providers/accounts/automatic-switch-onward'
import type {
  UsageLimitContinueSendCut as Cut,
  UsageLimitTrackedAttempt as Attempt
} from './structured-agent-session-usage-limit-send'
import {
  activeUsageLimitCut,
  isUsageLimitCutStillBlocked,
  openUsageLimitChats,
  readCleanupUsageLimitWaitForController,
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
  private running = false
  private activePass: Promise<boolean> | undefined
  private waitingWakes = 0
  private wakeChain: Promise<unknown> = Promise.resolve()
  private rerun = false
  private discardReruns = 0
  private disposed = false
  private readonly pendingHoldIds = new Set<string>()
  private holdWakeScheduled = false
  private readonly attempts = new Map<string, Attempt>()
  private readonly cancelling = new Set<string>()
  private readonly holds: UsageLimitAccountHolds
  private readonly cold: UsageLimitColdCuts
  private shown = new Set<string>()
  private readonly limitedProviders: UsageLimitProviderTracker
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
    this.holds = new UsageLimitAccountHolds(deps.agentHasOpenWork, deps.accountSwitch?.isMoved)
    const switchReset = (id: string, cut: HostUsageLimitCut) => this.holds.withSwitchReset(id, cut)
    this.cold = new UsageLimitColdCuts({ ...deps, logger: deps.host.logger, switchReset })
    this.limitedProviders = new UsageLimitProviderTracker(
      deps.host.usageLimitAutoContinue?.setUsageLimitedProviders
    )
    deps.accountSwitch?.bind({
      running: () => !this.disposed,
      cancelling: (id, cut) => this.cancelling.has(JSON.stringify([id, identity(cut)])),
      readCut: (id) =>
        this.cold.readForSweep(id).then((c) => (c === 'unreadable' ? null : this.activeCut(id, c))),
      onHold: (sessionId) => this.wakeForHold(sessionId)
    })
  }

  start(): void {
    // Seeded, so a chat closed before the first sweep is still told closed.
    this.shown = new Set(openUsageLimitChats(this.deps.host.store))
    this.deps.unopenedRoots?.schedule()
    this.timer = setInterval(() => void this.tick(), 10_000)
    this.timer.unref?.()
    // A newly selected saved account can free a held chat at once.
    this.stopAccounts = this.deps.host.usageLimitAutoContinue?.subscribeAccounts?.(this.tick)
    this.stopSettings = subscribeUsageLimitSettings({
      subscribe: this.deps.host.usageLimitAutoContinue?.subscribe,
      enabled: this.enabled,
      switchingOn: this.switchingOn,
      onEnabledChanged: () => this.told.forEach((listener) => listener()),
      onDisabled: () => void this.tick(),
      onPublish: () =>
        void this.publishScheduled().catch((error: unknown) =>
          this.warn('publishing usage-limit schedules failed', error)
        )
    })
  }

  private warn = (message: string, error: unknown): void =>
    void this.deps.host.logger.warn(message, { scope: 'usage-limit-continue', error })

  private enabled = (): boolean => this.deps.host.usageLimitAutoContinue?.isEnabled() === true
  private switchingOn = (): boolean =>
    this.deps.host.usageLimitAutoContinue?.isAutomaticAccountSwitchingOn?.() === true
  private activeCut = (id: string, read: HostUsageLimitCut | null) =>
    activeUsageLimitCut(this.deps.host.store.getRecord(id), read)
  private publishScheduled = (): Promise<void> =>
    publishScheduledUsageLimits(this.deps, this.cold, this.activeCut)

  dispose(): void {
    this.disposed = true
    clearInterval(this.timer)
    this.stopSettings?.()
    this.stopAccounts?.()
    this.deps.unopenedRoots?.dispose()
    this.pendingHoldIds.clear()
    ;[
      this.limitedProviders,
      this.limitReached,
      this.cold,
      this.attempts,
      this.holds,
      this.deps.accountSwitch
    ].forEach((c) => c?.clear())
  }

  private wakeForHold(sessionId: string): void {
    if (!this.disposed) {
      this.pendingHoldIds.add(sessionId)
      if (!this.holdWakeScheduled) {
        this.holdWakeScheduled = true
        queueMicrotask(() => {
          this.holdWakeScheduled = false
          void (this.waitingWakes === 0 && this.flushPending())
        })
      }
    }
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
      this.limitedProviders.noteCut(
        id,
        isUsageLimitCutStillBlocked(id, read, this.holds, this.deps.now()),
        this.deps.host.store
      )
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
    this.noteLimitedCut(id, active?.signedOut ? null : active)
    return resolveUsageLimitReadState({ ...this.sweepBase(), id, active })
  }

  isSessionCachedOrLoaded = (id: string): boolean => this.deps.sessions.has(id) || this.cold.has(id)

  private core = () => [this.deps, this.cold, this.holds, this.attempts] as const

  readCleanupUsageLimitWait = (id: string, options?: { signal?: AbortSignal }) =>
    readCleanupUsageLimitWaitForController(
      id,
      options,
      ...this.core(),
      this.readState,
      this.eligible
    )

  switchHoldsEnd = (id: string, cut: HostUsageLimitCut | null | undefined) =>
    this.deps.accountSwitch?.holdsEnd(id, this.activeCut(id, cut ?? null)) ?? false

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
  ): Promise<void> => updateUsageLimitCancel({ ...this.sweepBase(), input, write, allowSwitch })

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
        activePass: () => this.activePass,
        runScopedPass: (ids, c) => this.runPass(ids, c, false),
        setWaiting: (d) => void ((this.waitingWakes += d) === 0 && d < 0 && this.flushPending())
      })
    )
    this.wakeChain = next.catch(() => {})
    return next
  }

  private async runPass(
    scopedIds?: ReadonlySet<string>,
    continued?: Set<string>,
    chainFollowUp = true
  ): Promise<boolean> {
    if (this.disposed || this.running || (!scopedIds && this.waitingWakes > 0)) {
      this.rerun ||= !this.disposed && !scopedIds
      return false
    }
    this.running = true
    const pass = (async () => {
      try {
        const visible = scopedIds ? null : openUsageLimitChats(this.deps.host.store)
        if (visible) {
          this.retainShown(visible)
          this.deps.unopenedRoots?.schedule(visible)
          await this.cold.readUnread(visible)
        }
        const { movedAny, discardedAttribution } = await runUsageLimitContinueSweep({
          ...this.sweepBase(),
          candidates: scopedIds ?? visible ?? [],
          scopedIds,
          onContinued: continued ? (id) => continued.add(id) : undefined
        })
        const rerunForDiscard = discardedAttribution && this.discardReruns < 2
        this.discardReruns = rerunForDiscard ? this.discardReruns + 1 : 0
        if (chainFollowUp && (movedAny || rerunForDiscard)) {
          void (scopedIds
            ? scopedIds.forEach((id) => this.pendingHoldIds.add(id))
            : (this.rerun = true))
        }
        return discardedAttribution
      } catch (error) {
        this.warn(`usage-limit ${scopedIds ? 'held-chat' : 'continue'} sweep failed`, error)
        return false
      } finally {
        this.running = false
        this.activePass = undefined
      }
    })()
    const discarded = await (this.activePass = pass)
    if (chainFollowUp && this.waitingWakes === 0) {
      await this.flushPending()
    }
    return discarded
  }

  private async flushPending(): Promise<void> {
    if (!this.disposed && !this.running) {
      if (this.rerun) {
        this.rerun = false
        await this.tick()
      } else if (this.pendingHoldIds.size > 0) {
        const next = new Set(this.pendingHoldIds)
        this.pendingHoldIds.clear()
        await this.runPass(next)
      }
    }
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
