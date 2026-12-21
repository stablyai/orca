import {
  UsageLimitSweepSchedule,
  publishScheduledUsageLimits,
  subscribeUsageLimitSettings
} from './structured-agent-session-usage-limit-schedule'
import type {
  AccountSwitchVerdict,
  UsageLimitSweepDeps
} from './structured-agent-session-host-background'
import {
  matchesUsageLimitReply,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  resolveUsageLimitReadState,
  retainUsageLimitShown,
  runUsageLimitContinueSweep,
  updateUsageLimitCancel
} from './structured-agent-session-usage-limit-sweep'
import * as limitTelemetry from '../../../telemetry/automatic-account-switch-limit-telemetry'
import { NativeChatResetContinueTracker } from '../../../telemetry/native-chat-reset-continue-telemetry'
import { UsageLimitProviderFallbackRunner } from './structured-agent-session-usage-limit-fallback'
import { UsageLimitProviderTracker } from './structured-agent-session-usage-limit-providers'
import { followMove, timedQuota } from './structured-agent-session-usage-limit-account-cache'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  isSignedOutContinueAllowed,
  modelFallbackBlocked
} from '../../../providers/accounts/automatic-switch-onward'
import type * as send from './structured-agent-session-usage-limit-send'
import {
  activeUsageLimitCut,
  cancelsCut,
  isUsageLimitAttemptExhausted,
  isUsageLimitCutStillBlocked,
  openUsageLimitChats,
  isUsageLimitChatOpen,
  readCleanupUsageLimitWaitForController,
  readUsageLimitCutDispositionForController,
  usageLimitCutContinuable,
  waitingForManualContinue,
  wholeAccountStillSpent,
  type UsageLimitCutDisposition
} from './structured-agent-session-usage-limit-disposition'

import { SelectedAccountChats } from './structured-agent-session-usage-limit-selected'

/** Scheduling is derived from the current cut; only a person's cancellation survives restart. */
export class StructuredAgentSessionUsageLimitContinue {
  private timer: ReturnType<typeof setInterval> | undefined
  private stopSettings: (() => void) | undefined
  private stopAccounts?: () => void
  private disposed = false
  private readonly attempts = new Map<string, send.UsageLimitTrackedAttempt>()
  private readonly restarts = new Map<string, send.UsageLimitRestart>()
  private readonly cancelling = new Set<string>()
  private readonly holds: UsageLimitAccountHolds
  private readonly cold: UsageLimitColdCuts
  readonly selected: SelectedAccountChats
  private readonly schedule: UsageLimitSweepSchedule
  private shown = new Set<string>()
  private readonly limitedProviders: UsageLimitProviderTracker
  private readonly fallback: UsageLimitProviderFallbackRunner
  private readonly limitReached: limitTelemetry.AutomaticSwitchLimitReachedDeduper
  private readonly startedAt: number
  private readonly reset: NativeChatResetContinueTracker
  private readonly owed = new Map<string, string | undefined>()
  private readonly told = new Set<(sessionId?: string) => void>()

  recoverUnopenedRoots = (ids?: readonly string[]) =>
    this.deps.unopenedRoots?.recoverNow(ids) ?? Promise.resolve()

  switchSettled = (id: string) => this.told.forEach((listener) => listener(id))

  onDispositionChange(listener: (sessionId?: string) => void): () => void {
    this.told.add(listener)
    return () => this.told.delete(listener)
  }

  constructor(private readonly deps: UsageLimitSweepDeps) {
    this.limitReached =
      deps.accountSwitch?.limits ?? new limitTelemetry.AutomaticSwitchLimitReachedDeduper()
    this.startedAt = deps.now()
    this.reset = new NativeChatResetContinueTracker(deps.now, deps.host)
    this.holds = new UsageLimitAccountHolds(deps.agentHasOpenWork, deps.accountSwitch?.isMoved)
    const switchReset = (id: string, cut: HostUsageLimitCut) =>
      this.holds.withSwitchReset(id, timedQuota(deps, id, cut))
    this.cold = new UsageLimitColdCuts({
      ...deps,
      logger: deps.host.logger,
      switchReset,
      isOpen: (id) => !this.disposed && isUsageLimitChatOpen(deps.host.store, id)
    })
    this.fallback = new UsageLimitProviderFallbackRunner(
      deps,
      this.cold,
      this.activeCut,
      (id, cut) => {
        this.noteLimitReached(id, cut)
        this.noteLimitedCut(id, cut)
      },
      this.restarts
    )
    this.limitedProviders = new UsageLimitProviderTracker(
      deps.host.usageLimitAutoContinue?.setUsageLimitedProviders
    )
    this.selected = new SelectedAccountChats({
      deps,
      holds: this.holds,
      cold: this.cold,
      attempts: this.attempts,
      activeCut: this.activeCut,
      tick: this.tick,
      available: (id, cut, provider) => {
        if (this.disposed) {
          return false
        }
        // Commands alone go with switching on; subagents alone go while their account is spent.
        const switching =
          deps.host.usageLimitAutoContinue?.isAutomaticAccountSwitchingOn?.(provider)
        const held = deps.agentBusy?.(id, switching ? 'non-command' : undefined)
        return (
          !held ||
          (wholeAccountStillSpent(cut, deps.now()) && !deps.agentBusy?.(id, 'non-agent-or-owed'))
        )
      }
    })
    this.schedule = new UsageLimitSweepSchedule({
      store: deps.host.store,
      cold: this.cold,
      unopenedRoots: deps.unopenedRoots,
      warn: this.warn,
      retainShown: (visible) => this.retainShown(visible),
      isSessionCachedOrLoaded: this.isSessionCachedOrLoaded,
      sweep: async (candidates, scopedIds, onSwept) => {
        const budget = { sent: 0 }
        return runUsageLimitContinueSweep({
          deps: this.deps,
          holds: this.holds,
          cold: this.cold,
          attempts: this.attempts,
          restarts: this.restarts,
          selected: this.selected,
          budget,
          candidates: await this.fallback.remaining(candidates, onSwept, budget),
          scopedIds,
          onSwept,
          owed: this.owed,
          onOwedChange: this.switchSettled,
          activeCut: this.activeCut,
          noteLimitReached: this.noteLimitReached,
          noteLimitedCut: this.noteLimitedCut,
          continuable: this.continuable,
          eligible: this.eligible,
          resetContinue: this.reset,
          publishScheduled: this.publishScheduled
        })
      }
    })
    deps.accountSwitch?.bind({
      running: () => !this.disposed,
      cancelling: (id, cut) =>
        this.cancelling.has(JSON.stringify([id, identity(cut)])) ||
        this.cancelling.has(
          JSON.stringify([id, identity({ turnItemId: cut.turnItemId, resetsAt: 0 })])
        ),
      readCut: async (id) => {
        // A sweep already in flight may have read the journal before this turn failed.
        const c = deps.sessions.has(id)
          ? await deps.readLoadedCut(id)
          : await this.cold.readForSweep(id, true)
        return c === 'unreadable' ? null : this.activeCut(id, c)
      },
      onHold: (sessionId) => this.schedule.wakeForHold(sessionId)
    })
  }

  tick = (): Promise<void> => this.schedule.tick()

  start(): void {
    this.shown = new Set(openUsageLimitChats(this.deps.host.store))
    this.shown.forEach((id) => this.deps.unopenedRoots?.mark(id))
    this.deps.unopenedRoots?.tick()
    this.timer = setInterval(() => void this.tick(), 10_000)
    this.timer.unref?.()
    this.stopAccounts = this.deps.host.usageLimitAutoContinue?.subscribeAccounts?.(this.tick)
    this.stopSettings = subscribeUsageLimitSettings(
      this.deps,
      this.schedule,
      this.told,
      this.publishScheduled,
      this.warn
    )
  }

  private warn = (message: string, error: unknown): void =>
    void this.deps.host.logger.warn(message, { scope: 'usage-limit-continue', error })

  private activeCut = (id: string, read: HostUsageLimitCut | null) => {
    if (read && modelFallbackBlocked(read, this.deps.host.usageLimitAutoContinue, this.deps.now)) {
      return null
    }
    return activeUsageLimitCut(
      this.deps.host.store.getRecord(id),
      read && timedQuota(this.deps, id, read)
    )
  }

  private publishScheduled = (): Promise<void> =>
    publishScheduledUsageLimits(this.deps, this.cold, this.activeCut)

  dispose(): void {
    this.disposed = true
    clearInterval(this.timer)
    this.stopSettings?.()
    this.stopAccounts?.()
    this.deps.stopRootCommits?.()
    this.deps.unopenedRoots?.dispose()
    this.schedule.dispose()
    this.limitedProviders.clear()
    this.limitReached.clear()
    this.reset.clear()
    this.owed.clear()
    this.cold.clear()
    this.attempts.clear()
    this.fallback.clear()
    this.restarts.clear()
    this.selected.retain(new Set())
    this.holds.clear()
    this.deps.accountSwitch?.clear()
  }

  private noteLimitReached = (id: string, read: HostUsageLimitCut | null): void => {
    if (!this.disposed && read) {
      limitTelemetry.noteChatUsageLimitReached(
        this.limitReached,
        id,
        read,
        this.deps,
        this.startedAt
      )
    }
  }

  private noteLimitedCut = (id: string, read: HostUsageLimitCut | null): void => {
    if (!this.disposed) {
      const blocked = isUsageLimitCutStillBlocked(id, read, this.holds, this.deps.now())
      this.limitedProviders.noteCut(id, blocked, this.deps.host.store)
    }
  }

  forget = (id: string): void => {
    this.cold.forget(id)
    this.deps.unopenedRoots?.clear(id)
    this.deps.unopenedRoots?.mark(id)
  }

  evicted = (id: string): void => this.deps.unopenedRoots?.mark(id)

  invalidateSavedCut = (id: string): void => this.cold.forget(id)

  recovered = (id: string): void => {
    this.cold.forget(id)
    this.schedule.wakeForHold(id, true)
  }

  private retainShown(visible: readonly string[]): void {
    const { accountSwitch: sw } = this.deps
    this.shown = retainUsageLimitShown({
      visible,
      prevShown: this.shown,
      onShown: this.deps.unopenedRoots?.mark,
      onHidden: this.deps.unopenedRoots?.clear,
      told: this.told,
      attempts: this.attempts,
      hasRecord: (id) => !!this.deps.host.store.getRecord(id),
      owed: this.owed,
      retainables: [this.selected, this.limitedProviders, this.cold, this.holds, sw, this.reset]
    })
  }

  readState = (id: string, read: HostUsageLimitCut | null) => {
    const active = this.activeCut(id, read)
    this.noteLimitReached(id, active)
    this.noteLimitedCut(id, active?.signedOut || active?.switchOnly ? null : active)
    return resolveUsageLimitReadState({
      deps: this.deps,
      holds: this.holds,
      attempts: this.attempts,
      id,
      active,
      eligible: this.eligible
    })
  }

  isSessionCachedOrLoaded = (id: string): boolean => this.deps.sessions.has(id) || this.cold.has(id)

  readCleanupUsageLimitWait = (id: string, options?: { signal?: AbortSignal }) =>
    readCleanupUsageLimitWaitForController(
      id,
      options,
      this.deps,
      this.cold,
      this.holds,
      this.attempts,
      this.readState,
      this.eligible
    )

  switchHoldsEnd = (id: string, cut: HostUsageLimitCut | null | undefined) =>
    // A paused chat rests instead of showing as working until Resume.
    cut &&
    (this.deps.host.chatPaused?.(id) || this.deps.host.adapter?.usageLimitWork?.(id)?.schedule)
      ? false
      : (this.deps.accountSwitch?.holdsEnd(id, this.activeCut(id, cut ?? null)) ?? false)

  awaitLimitSwitch = async (
    id: string,
    turnItemId: string
  ): Promise<AccountSwitchVerdict | null> => {
    await this.deps.host.adapter?.usageLimitResetRead?.(id, turnItemId)
    return this.deps.accountSwitch?.awaitSwitch(id, turnItemId) ?? null
  }

  /** Only the outward notice waits. The next account needs to claim the cut immediately. */
  noticeAt = async (id: string, turnItemId: string) => {
    const verdict = await this.awaitLimitSwitch(id, turnItemId)
    if (verdict === 'moved') {
      return 'moved'
    }
    const cut = this.activeCut(id, await this.deps.readLoadedCut(id))
    if (this.disposed) {
      return 'moved'
    }
    if (cut && !matchesUsageLimitReply(cut, turnItemId)) {
      return 'superseded'
    }
    if (cut && cancelsCut(this.deps.host.store.getRecord(id)?.usageLimitContinueCancel, cut)) {
      return undefined
    }
    if (cut && this.deps.host.chatPaused?.(id) && this.onwardPending(id, cut)) {
      return 'moved'
    }
    if (verdict === 'held' && (!cut || !this.holds.isSwitchedMove(id, cut))) {
      return 'held'
    }
    if (cut?.signedOut && this.onwardPending(id, cut)) {
      const now = this.deps.now()
      const hold = this.holds.verdict(id, cut, now)
      return !hold.unknownReset && !hold.awaitingRoom && hold.resetsAt > now
        ? hold.resetsAt
        : 'held'
    }
    const shown = this.readState(id, cut)
    const reset =
      shown?.state === 'scheduled'
        ? (shown.switchResetAt ?? shown.continueAt ?? shown.resetsAt)
        : undefined
    return verdict === 'held' && (!reset || reset <= this.deps.now()) ? 'held' : reset
  }

  disposition = async (id: string, turnItemId: string): Promise<UsageLimitCutDisposition> =>
    (await this.readDisposition(id, turnItemId)).disposition

  pendingReplyTurn = async (id: string, turnItemId: string) => {
    const cut = await this.readDisposition(id, turnItemId)
    return cut.disposition === 'pending' ? cut.turnItemId : undefined
  }

  private readDisposition = async (id: string, turnItemId: string) => {
    await this.deps.host.adapter?.usageLimitResetRead?.(id, turnItemId)
    return readUsageLimitCutDispositionForController(
      id,
      turnItemId,
      this.deps,
      this.cold,
      this.holds,
      this.attempts,
      (sessionId, cut) =>
        Boolean(this.deps.accountSwitch?.holdsEnd(sessionId, this.activeCut(sessionId, cut))) ||
        this.onwardPending(sessionId, cut)
    )
  }

  private onwardPending = (
    id: string,
    cut: HostUsageLimitCut
  ): cut is send.UsageLimitContinueSendCut =>
    this.eligible(id, cut) && !isUsageLimitAttemptExhausted(cut, this.attempts.get(id))

  private eligible = (
    id: string,
    cut: HostUsageLimitCut,
    schedulable?: boolean
  ): cut is send.UsageLimitContinueSendCut =>
    this.continuable(id, cut) &&
    (!waitingForManualContinue(this.deps, this.holds, id, cut) ||
      this.selected.followsPick(id, cut)) &&
    (schedulable ?? this.holds.schedulable(id, cut, this.deps.now()))

  private continuable = (id: string, cut: HostUsageLimitCut): boolean =>
    !this.disposed &&
    usageLimitCutContinuable(this.deps.host, id, cut) &&
    (!cut.switchOnly || (this.holds.isSwitchedMove(id, cut) && followMove(this.deps, id, cut))) &&
    isSignedOutContinueAllowed(this.deps.host, id, cut)

  private updateCancel = (
    input: { sessionId: string; turnItemId: string; resetsAt: number },
    write: (id: string, cut: { turnItemId: string; resetsAt: number }) => Promise<unknown>,
    allowSwitch = false
  ): Promise<void> =>
    updateUsageLimitCancel({
      deps: this.deps,
      holds: this.holds,
      cold: this.cold,
      activeCut: this.activeCut,
      input,
      write,
      allowSwitch
    })

  cancel = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> => {
    const key = JSON.stringify([input.sessionId, identity(input)])
    this.cancelling.add(key)
    return this.updateCancel(input, this.deps.host.store.cancelUsageLimitContinue).finally(() => {
      this.cancelling.delete(key)
      this.switchSettled(input.sessionId)
    })
  }

  resume = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> =>
    this.updateCancel(input, this.deps.host.store.clearUsageLimitContinueCancel, true)
}
