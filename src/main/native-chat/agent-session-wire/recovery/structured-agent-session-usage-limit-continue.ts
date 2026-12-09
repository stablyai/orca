import type {
  AccountSwitchVerdict,
  UsageLimitSweepDeps
} from './structured-agent-session-host-background'
import {
  switchFreeIdentity as attemptIdentity,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { UsageLimitProviderTracker } from './structured-agent-session-usage-limit-providers'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { runUsageLimitBotFallbackPass } from './structured-agent-session-usage-limit-bot-pass'
import { isSignedOutContinueAllowed } from '../../../providers/accounts/automatic-switch-onward'
import {
  sendUsageLimitContinue,
  takeReadyUsageLimitCuts,
  type UsageLimitContinueSendCut as Cut,
  type UsageLimitTrackedAttempt as Attempt
} from './structured-agent-session-usage-limit-send'
import {
  activeUsageLimitCut,
  isUsageLimitCutBlocked,
  openUsageLimitChats,
  readCleanupUsageLimitWaitForController,
  readUsageLimitCutDispositionForController,
  resolvePublishedUsageLimitState,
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
  private readonly attempts = new Map<string, Attempt>()
  private readonly cancelling = new Set<string>()
  private readonly holds: UsageLimitAccountHolds
  private readonly cold: UsageLimitColdCuts
  private shown = new Set<string>()
  private readonly limitedProviders: UsageLimitProviderTracker
  private readonly told = new Set<(sessionId?: string) => void>()

  /** A chat's (or, with none named, every chat's) continue may have ended without a status publish:
   *  the setting turned, or the chat closed. */
  onDispositionChange(listener: (sessionId?: string) => void): () => void {
    this.told.add(listener)
    return () => this.told.delete(listener)
  }

  constructor(private readonly deps: UsageLimitSweepDeps) {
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
      onHold: () => void this.tick()
    })
  }

  start(): void {
    // Seeded, so a chat closed before the first sweep is still told closed.
    this.shown = new Set(openUsageLimitChats(this.deps.host.store))
    this.timer = setInterval(() => void this.tick(), 10_000)
    this.timer.unref?.()
    // A newly selected saved account can free a held chat at once.
    this.stopAccounts = this.deps.host.usageLimitAutoContinue?.subscribeAccounts?.(this.tick)
    let prev = `${this.enabled()}:${this.switchingOn()}`
    this.stopSettings = this.deps.host.usageLimitAutoContinue?.subscribe(() => {
      const enabled = this.enabled()
      const switching = this.switchingOn()
      const next = `${enabled}:${switching}`
      if (next !== prev) {
        if (prev.startsWith('true:') !== enabled) {
          this.told.forEach((listener) => listener())
        }
        prev = next
        if (!enabled || !switching) {
          void this.tick()
        }
        void this.publishScheduled().catch((error: unknown) =>
          this.deps.host.logger.warn('publishing usage-limit schedules failed', {
            scope: 'usage-limit-continue',
            error
          })
        )
      }
    })
  }

  private enabled = (): boolean => this.deps.host.usageLimitAutoContinue?.isEnabled() === true
  private switchingOn = (): boolean =>
    this.deps.host.usageLimitAutoContinue?.isAutomaticAccountSwitchingOn?.() === true

  private activeCut = (id: string, read: HostUsageLimitCut | null) =>
    activeUsageLimitCut(this.deps.host.store.getRecord(id), read)

  /** Only a loaded chat with a cut has a schedule whose state can change; an unknown reset gains
   *  or loses one as the chat's account moves. */
  private async publishScheduled(): Promise<void> {
    for (const id of this.deps.sessions.keys()) {
      const cut = await this.cold.readForSweep(id)
      if (cut !== 'unreadable' && this.activeCut(id, cut)) {
        this.deps.publish(id)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    clearInterval(this.timer)
    this.stopSettings?.()
    this.stopAccounts?.()
    const { accountSwitch, botFallback } = this.deps
    ;[
      this.limitedProviders,
      this.cold,
      this.attempts,
      this.holds,
      accountSwitch,
      botFallback
    ].forEach((c) => c?.clear())
  }

  private noteLimitedCut(id: string, read: HostUsageLimitCut | null): void {
    if (!this.disposed) {
      const blocked = isUsageLimitCutBlocked(this.holds, id, read, this.deps.now())
      this.limitedProviders.noteCut(id, blocked, this.deps.host.store, read?.resetsAt)
    }
  }

  /** An opened chat reads its cut from the loaded journal; its hold stays until it is hidden. */
  forget = (id: string): void => this.cold.forget(id)

  /** Drops what the sweep keeps for chats no longer open. */
  private retainShown(visible: readonly string[]): void {
    const shown = new Set(visible)
    // A closed chat has no status publish when it never loaded: say its continue ended here.
    const closed = [...this.shown].filter((id) => !shown.has(id))
    this.shown = shown
    closed.forEach((id) => this.told.forEach((listener) => listener(id)))
    for (const id of [...this.attempts.keys()].filter((id) => !shown.has(id))) {
      this.attempts.delete(id)
    }
    const { accountSwitch, botFallback } = this.deps
    ;[this.limitedProviders, this.cold, this.holds, accountSwitch, botFallback].forEach((c) =>
      c?.retain(shown)
    )
  }

  readState = (
    id: string,
    read: HostUsageLimitCut | null
  ): AgentSessionStatusSummary['usageLimitContinue'] => {
    const active = this.activeCut(id, read)
    this.noteLimitedCut(id, active?.signedOut ? null : active)
    const cut = active && !active.signedOut ? this.holds.withSwitchReset(id, active) : null
    const now = this.deps.now()
    if (!cut || !this.holds.schedulable(id, cut, now)) {
      return undefined
    }
    const record = this.deps.host.store.getRecord(id)
    return resolvePublishedUsageLimitState({
      cut,
      hold: this.holds.verdict(id, cut, now),
      cancel: record?.usageLimitContinueCancel,
      attempt: this.attempts.get(id),
      isEligible: () => this.eligible(id, cut),
      record,
      auto: this.deps.host.usageLimitAutoContinue,
      now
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

  private updateCancel = (
    input: { sessionId: string; turnItemId: string; resetsAt: number },
    write: (id: string, cut: { turnItemId: string; resetsAt: number }) => Promise<unknown>,
    allowSwitch = false
  ): Promise<void> =>
    this.deps.serialize(input.sessionId, async () => {
      const read = this.activeCut(input.sessionId, await this.cold.read(input.sessionId, true))
      const cut = read && this.holds.withSwitchReset(input.sessionId, read)
      const switched = allowSwitch && cut?.resetFromSwitch && cut.turnItemId === input.turnItemId
      if (!cut || (identity(cut) !== identity(input) && !switched)) {
        return
      }
      await write(input.sessionId, { turnItemId: input.turnItemId, resetsAt: input.resetsAt })
      if (allowSwitch) {
        const provider = this.deps.host.store.getRecord(input.sessionId)?.provider
        this.deps.host.usageLimitAutoContinue?.allowSwitchForCut?.(provider, cut.turnEndedAt)
      }
      this.deps.publish(input.sessionId)
    })

  cancel = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> => {
    const key = JSON.stringify([input.sessionId, identity(input)])
    this.cancelling.add(key)
    const write = this.deps.host.store.cancelUsageLimitContinue
    return this.updateCancel(input, write).finally(() => this.cancelling.delete(key))
  }

  resume = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> =>
    this.updateCancel(input, this.deps.host.store.clearUsageLimitContinueCancel, true)

  tick = async (): Promise<void> => {
    if (this.disposed) {
      return
    }
    if (this.running) {
      this.rerun = true
      return
    }
    this.running = true
    try {
      const visible = openUsageLimitChats(this.deps.host.store)
      this.retainShown(visible)
      await this.cold.readUnread(visible)
      this.holds.beginPass(this.deps.now())
      const automatic = this.deps.accountSwitch?.begin(
        (id, cut) => this.holds.withSwitchReset(id, cut).resetFromSwitch === true
      )
      const due: { id: string; cut: Cut; at: number }[] = []
      for (const id of visible) {
        if (!this.deps.sessions.has(id) && !this.cold.has(id)) {
          continue
        }
        const rawRead = await this.cold.readForSweep(id)
        // Unreadable is not "no cut": its attempt record must survive to guard a repeat send.
        const read = rawRead === 'unreadable' ? rawRead : this.activeCut(id, rawRead)
        if (read === 'unreadable') {
          continue
        }
        // Before the overdue check: after a restart only the reading still knows a later reset,
        // and a switched account frees the chat before it, even when its reset is unknown.
        if (read) {
          automatic?.collect(id, read)
          await this.holds.attribute(id, this.deps.host, read, this.deps.now())
        }
        this.noteLimitedCut(id, read?.signedOut ? null : read)
        const cut = read && this.holds.withSwitchReset(id, read)
        if (!cut || this.attempts.get(id)?.identity !== attemptIdentity(cut)) {
          this.attempts.delete(id)
        }
        const attempt = this.attempts.get(id)
        if (
          !cut ||
          !this.continuable(id, cut) ||
          attempt?.unconfirmed ||
          (attempt?.count ?? 0) >= 5
        ) {
          continue
        }
        this.holds.askForRelaunchRoom(id, cut, this.deps.now())
        if (!this.eligible(id, cut)) {
          continue
        }
        const retryAt =
          attempt && attempt.count > 0 ? attempt.at + 60_000 * 2 ** (attempt.count - 1) : 0
        if (this.holds.ready(id, cut, this.deps.now(), retryAt)) {
          due.push({ id, cut, at: attempt?.at ?? 0 })
        }
      }
      const accountsMoved = (await automatic?.apply()) === true
      this.rerun ||= accountsMoved
      const switched = await runUsageLimitBotFallbackPass({
        deps: this.deps,
        providers: this.limitedProviders,
        cold: this.cold,
        holds: this.holds,
        deferred: accountsMoved,
        isContinuable: (id, cut) =>
          this.continuable(id, cut) && !this.cancelling.has(JSON.stringify([id, identity(cut)]))
      })
      // Publish after attribution so account or auth-method moves update loaded chats in the same tick.
      await this.publishScheduled()
      // One at a time, since a cold send can start an agent process; the rest stay due for later
      // passes, so a reset that frees many chats does not start their agents all at once.
      for (const next of takeReadyUsageLimitCuts(due, switched)) {
        await this.send(next.id, next.cut)
      }
    } catch (error) {
      this.deps.host.logger.warn('usage-limit continue sweep failed', {
        scope: 'usage-limit-continue',
        error
      })
    } finally {
      this.running = false
      if (this.rerun && !this.disposed) {
        this.rerun = false
        void this.tick()
      }
    }
  }

  private send(id: string, cut: Cut): Promise<void> {
    const { deps, holds, cold, attempts, eligible } = this
    return sendUsageLimitContinue({ deps, holds, cold, attempts, eligible, id, cut })
  }
}
