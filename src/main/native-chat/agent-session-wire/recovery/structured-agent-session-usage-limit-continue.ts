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
  sendSwitchedUsageLimitContinue,
  subscribeUsageLimitSettings
} from './structured-agent-session-usage-limit-sweep'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import {
  AutomaticSwitchLimitReachedDeduper,
  noteChatUsageLimitReached
} from '../../../telemetry/automatic-account-switch-limit-telemetry'
import { UsageLimitProviderTracker } from './structured-agent-session-usage-limit-providers'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { runUsageLimitBotFallbackPass } from './structured-agent-session-usage-limit-bot-pass'
import { createUsageLimitCancel } from './structured-agent-session-usage-limit-cancel'
import { createUsageLimitHoldWake } from './structured-agent-session-usage-limit-hold-wake'
import { isSignedOutContinueAllowed } from '../../../providers/accounts/automatic-switch-onward'
import {
  USAGE_LIMIT_CONTINUE_SENDS_PER_PASS,
  type UsageLimitContinueSendCut as Cut,
  type UsageLimitTrackedAttempt as Attempt
} from './structured-agent-session-usage-limit-send'
import {
  activeUsageLimitCut,
  isUsageLimitCutBlocked,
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
  private rerun = false
  private disposed = false
  private readonly holdWake = createUsageLimitHoldWake({
    isDisposed: () => this.disposed,
    isRunning: () => this.running,
    runPass: (scopedIds) => this.runPass(scopedIds)
  })
  private readonly attempts = new Map<string, Attempt>()
  private readonly cancelling = new Set<string>()
  private readonly holds: UsageLimitAccountHolds
  private readonly cold: UsageLimitColdCuts
  private shown = new Set<string>()
  private readonly limitedProviders: UsageLimitProviderTracker
  private readonly cancelWrites: ReturnType<typeof createUsageLimitCancel>
  private readonly limitReached = new AutomaticSwitchLimitReachedDeduper()
  private readonly startedAt: number
  private readonly told = new Set<(sessionId?: string) => void>()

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
    this.cancelWrites = createUsageLimitCancel({
      deps: this.deps,
      cold: this.cold,
      holds: this.holds,
      activeCut: this.activeCut,
      cancelling: this.cancelling
    })
    deps.accountSwitch?.bind({
      running: () => !this.disposed,
      cancelling: (id, cut) => this.cancelling.has(JSON.stringify([id, identity(cut)])),
      readCut: (id) =>
        this.cold.readForSweep(id).then((c) => (c === 'unreadable' ? null : this.activeCut(id, c))),
      onHold: (sessionId) => this.holdWake.wake(sessionId)
    })
  }

  start(): void {
    // Seeded, so a chat closed before the first sweep is still told closed.
    this.shown = new Set(openUsageLimitChats(this.deps.host.store))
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
    this.holdWake.clear()
    ;[
      this.limitedProviders,
      this.limitReached,
      this.cold,
      this.attempts,
      this.holds,
      this.deps.accountSwitch
    ].forEach((c) => c?.clear())
    this.deps.botFallback?.clear()
  }

  private noteLimitReached = (id: string, read: HostUsageLimitCut | null): void => {
    if (
      !this.disposed &&
      read &&
      !read.signedOut &&
      read.turnEndedAt !== undefined &&
      read.turnEndedAt >= this.startedAt
    ) {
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
      const blocked = isUsageLimitCutBlocked(this.holds, id, read, this.deps.now())
      this.limitedProviders.noteCut(id, blocked, this.deps.host.store, read?.resetsAt)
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
      retainables: [
        this.limitedProviders,
        this.cold,
        this.holds,
        this.deps.accountSwitch,
        this.deps.botFallback
      ]
    })
  }

  readState = (
    id: string,
    read: HostUsageLimitCut | null
  ): AgentSessionStatusSummary['usageLimitContinue'] => {
    const active = this.activeCut(id, read)
    this.noteLimitReached(id, active)
    this.noteLimitedCut(id, active?.signedOut ? null : active)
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
    this.deps.accountSwitch?.holdsEnd(id, this.activeCut(id, cut ?? null)) ?? false

  awaitLimitSwitch = (id: string, turnItemId: string): Promise<AccountSwitchVerdict | null> =>
    this.deps.accountSwitch?.awaitSwitch(id, turnItemId) ?? Promise.resolve(null)

  /** See usageLimitCutDisposition; the cut read as the journal stands now. */
  disposition = (id: string, turnItemId: string): Promise<UsageLimitCutDisposition> =>
    readUsageLimitCutDispositionForController(
      id,
      turnItemId,
      this.deps,
      this.cold,
      this.holds,
      this.attempts,
      this.enabled
    )

  private eligible = (id: string, cut: HostUsageLimitCut): cut is Cut =>
    this.continuable(id, cut) && this.holds.schedulable(id, cut, this.deps.now())

  private continuable = (id: string, cut: HostUsageLimitCut): boolean =>
    !this.disposed &&
    usageLimitCutContinuable(this.deps.host, id, cut) &&
    isSignedOutContinueAllowed(this.deps.host, id, cut)

  cancel = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> =>
    this.cancelWrites.cancel(input)

  resume = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> =>
    this.cancelWrites.resume(input)

  tick = (): Promise<void> => this.runPass()

  private async runPass(scopedIds?: ReadonlySet<string>): Promise<void> {
    if (this.disposed || this.running) {
      this.rerun ||= !this.disposed && !scopedIds
      return
    }
    this.running = true
    try {
      const visible = scopedIds ? null : openUsageLimitChats(this.deps.host.store)
      if (visible) {
        this.retainShown(visible)
        await this.cold.readUnread(visible)
      }
      const movedAny = await runUsageLimitContinueSweep({
        deps: this.deps,
        holds: this.holds,
        cold: this.cold,
        attempts: this.attempts,
        candidates: scopedIds ?? visible ?? [],
        scopedIds,
        sendsPerPass: USAGE_LIMIT_CONTINUE_SENDS_PER_PASS,
        activeCut: this.activeCut,
        noteLimitReached: this.noteLimitReached,
        noteLimitedCut: this.noteLimitedCut,
        continuable: this.continuable,
        eligible: this.eligible,
        publishScheduled: () => this.publishScheduled(),
        send: (id, cut) =>
          sendSwitchedUsageLimitContinue({
            deps: this.deps,
            holds: this.holds,
            cold: this.cold,
            attempts: this.attempts,
            eligible: this.eligible,
            id,
            cut
          }),
        // The bot fallback runs after the account moves and before the publish, so the publish
        // carries the switched chats too; each switch spends one of the pass's sends.
        botFallback: ({ deferred }) =>
          runUsageLimitBotFallbackPass({
            deps: this.deps,
            providers: this.limitedProviders,
            cold: this.cold,
            holds: this.holds,
            deferred,
            isContinuable: (id, cut) =>
              this.continuable(id, cut) && !this.cancelling.has(JSON.stringify([id, identity(cut)]))
          })
      })
      if (movedAny && scopedIds) {
        scopedIds.forEach((id) => this.holdWake.wake(id))
      } else if (movedAny) {
        this.rerun = true
      }
    } catch (error) {
      this.warn(
        scopedIds ? 'usage-limit held-chat sweep failed' : 'usage-limit continue sweep failed',
        error
      )
    } finally {
      this.running = false
      if (!this.disposed && this.rerun) {
        this.rerun = false
        void this.tick()
      } else if (!this.disposed) {
        const next = this.holdWake.drainPending()
        if (next) {
          void this.runPass(next)
        }
      }
    }
  }
}
