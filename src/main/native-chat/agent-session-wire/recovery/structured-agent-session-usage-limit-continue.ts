import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '../../../../shared/settings/host-owned-settings'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import {
  switchFreeIdentity as attemptIdentity,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { UsageLimitProviderTracker } from './structured-agent-session-usage-limit-providers'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  sendUsageLimitContinue,
  type UsageLimitContinueSendCut as Cut,
  type UsageLimitTrackedAttempt as Attempt
} from './structured-agent-session-usage-limit-send'
import {
  isUsageLimitChatOpen,
  openUsageLimitChats,
  readCleanupUsageLimitWaitForController,
  resolvePublishedUsageLimitState,
  usageLimitCutContinuable,
  usageLimitCutDisposition,
  type UsageLimitCutDisposition
} from './structured-agent-session-usage-limit-disposition'

/** Sends per 10 s pass; 64 limited chats freed by one reset start over about 5 minutes. */
export const USAGE_LIMIT_CONTINUE_SENDS_PER_PASS = 2

export { readSavedUsageLimitCut } from './structured-agent-session-usage-limit-chain'

/** Scheduling is derived from the current cut; only a person's cancellation survives restart. */
export class StructuredAgentSessionUsageLimitContinue {
  private timer: ReturnType<typeof setInterval> | undefined
  private stopSettings: (() => void) | undefined
  private stopAccounts?: () => void
  private stopSwitchEvidence?: () => void
  private pendingSwitches?: { apply: () => Promise<void> }
  private running = false
  private nextTick: boolean | undefined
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
    this.holds = new UsageLimitAccountHolds(deps.agentHasOpenWork)
    const switchReset = (id: string, cut: HostUsageLimitCut) => this.holds.withSwitchReset(id, cut)
    this.cold = new UsageLimitColdCuts({ ...deps, logger: deps.host.logger, switchReset })
    this.limitedProviders = new UsageLimitProviderTracker(
      deps.host.usageLimitAutoContinue?.setUsageLimitedProviders
    )
  }

  start(): void {
    // Seeded, so a chat closed before the first sweep is still told closed.
    this.shown = new Set(openUsageLimitChats(this.deps.host.store))
    this.timer = setInterval(() => void this.tick(), 10_000)
    this.timer.unref?.()
    // A newly selected saved account can free a held chat at once.
    this.stopAccounts = this.deps.host.usageLimitAutoContinue?.subscribeAccounts?.(this.tick)
    this.stopSwitchEvidence = this.deps.host.usageLimitAutoContinue?.subscribeSwitchEvidence?.(
      (provider) => {
        if (this.deps.switchRetries?.evidenceChanged(provider)) {
          this.deps.switchRetries.wake(this.tickSwitchEvidence)
        }
      }
    )
    let enabled = this.enabled()
    this.stopSettings = this.deps.host.usageLimitAutoContinue?.subscribe(() => {
      this.deps.switchRetries?.cancelReads()
      for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
        if (this.deps.switchRetries?.evidenceChanged(provider)) {
          this.deps.switchRetries.wake(this.tickSwitchEvidence)
        }
      }
      // Other settings writes change nothing published here.
      if (this.enabled() !== enabled) {
        enabled = !enabled
        this.told.forEach((listener) => listener())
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
  private tickSwitchEvidence = (): Promise<void> =>
    this.tick(!this.deps.switchRetries?.takeDiscovery())

  /** Only a loaded chat with a cut has a schedule whose state can change; an unknown reset gains
   *  or loses one as the chat's account moves. */
  private async publishScheduled(): Promise<void> {
    for (const id of this.deps.sessions.keys()) {
      const cut = await this.cold.readForSweep(id)
      if (cut !== 'unreadable' && cut !== null) {
        this.deps.publish(id)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    clearInterval(this.timer)
    this.stopSettings?.()
    this.stopAccounts?.()
    this.stopSwitchEvidence?.()
    this.deps.switchRetries?.clear()
    this.pendingSwitches = undefined
    this.limitedProviders.clear()
    this.cold.clear()
    this.attempts.clear()
    this.holds.clear()
  }

  private isCutStillBlocked(id: string, read: HostUsageLimitCut | null): boolean {
    if (!read) {
      return false
    }
    const cut = this.holds.withSwitchReset(id, read)
    if (cut.resetsAt === undefined) {
      return true
    }
    const now = this.deps.now()
    const hold = this.holds.verdict(id, { ...cut, resetsAt: cut.resetsAt }, now)
    return hold.unknownReset || hold.resetsAt > now
  }

  private noteLimitedCut(id: string, read: HostUsageLimitCut | null): void {
    if (!this.disposed) {
      this.limitedProviders.noteCut(id, this.isCutStillBlocked(id, read), this.deps.host.store)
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
    closed.forEach((id) => this.deps.switchRetries?.forgetCut(id))
    for (const id of [...this.attempts.keys()].filter((id) => !shown.has(id))) {
      this.attempts.delete(id)
    }
    this.limitedProviders.retain(shown)
    this.cold.retain(shown)
    this.holds.retain(shown)
  }

  readState = (
    id: string,
    read: HostUsageLimitCut | null
  ): AgentSessionStatusSummary['usageLimitContinue'] => {
    this.noteLimitedCut(id, read)
    this.deps.switchRetries?.noteCut(id, read, this.deps.host, this.tickSwitchEvidence)
    const cut = read && this.holds.withSwitchReset(id, read)
    // A cut Orca can never continue shows only the manual actions, whatever the setting.
    if (!cut || !this.holds.schedulable(id, cut, this.deps.now())) {
      return undefined
    }
    return resolvePublishedUsageLimitState({
      cut,
      hold: this.holds.verdict(id, cut, this.deps.now()),
      cancel: this.deps.host.store.getRecord(id)?.usageLimitContinueCancel,
      attempt: this.attempts.get(id),
      isEligible: () => this.eligible(id, cut)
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

  /** See usageLimitCutDisposition; the cut read as the journal stands now. */
  disposition = async (id: string, turnItemId: string): Promise<UsageLimitCutDisposition> => {
    const cut = await this.cold.read(id, true)
    const record = this.deps.host.store.getRecord(id)
    const attempt = this.attempts.get(id)
    return usageLimitCutDisposition({
      cut,
      turnItemId,
      continuable:
        cut !== null &&
        this.enabled() &&
        this.holds.schedulable(id, cut, this.deps.now()) &&
        record?.location.executionHostId === this.deps.host.store.hostId &&
        isUsageLimitChatOpen(this.deps.host.store, id),
      cancel: record?.usageLimitContinueCancel,
      attempt: cut && attempt?.identity === attemptIdentity(cut) ? attempt : undefined
    })
  }

  private eligible = (id: string, cut: HostUsageLimitCut): cut is Cut =>
    this.continuable(id, cut) && this.holds.schedulable(id, cut, this.deps.now())

  private continuable = (id: string, cut: HostUsageLimitCut): boolean =>
    !this.disposed && usageLimitCutContinuable(this.deps.host, id, cut)

  cancel = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> => {
    const key = JSON.stringify([input.sessionId, identity(input)])
    this.cancelling.add(key)
    return this.deps
      .serialize(input.sessionId, async () => {
        const cut = await this.cold.read(input.sessionId, true)
        if (!cut || identity(cut) !== identity(input)) {
          return
        }
        const { sessionId, turnItemId, resetsAt } = input
        await this.deps.host.store.cancelUsageLimitContinue(sessionId, { turnItemId, resetsAt })
        this.deps.publish(sessionId)
      })
      .finally(() => this.cancelling.delete(key))
  }

  tick = async (onlySwitches = false): Promise<void> => {
    if (this.disposed) {
      return
    }
    if (this.running) {
      this.nextTick = (this.nextTick ?? true) && onlySwitches
      return
    }
    // Off, nothing is sent, but an account switch still moves when Continue applies.
    this.running = true
    try {
      if (onlySwitches) {
        await this.pendingSwitches?.apply()
        return
      }
      const visible = openUsageLimitChats(this.deps.host.store)
      this.retainShown(visible)
      await this.cold.readUnread(visible)
      this.holds.beginPass(this.deps.now())
      const automatic = this.deps.beginAccountSwitch?.(
        () => !this.disposed,
        (id, cut) => this.cancelling.has(JSON.stringify([id, identity(cut)]))
      )
      this.pendingSwitches = automatic
      const due: { id: string; cut: Cut; at: number }[] = []
      for (const id of visible) {
        if (!this.deps.sessions.has(id) && !this.cold.has(id)) {
          continue
        }
        const read = await this.cold.readForSweep(id)
        // Unreadable is not "no cut": its attempt record must survive to guard a repeat send.
        if (read === 'unreadable') {
          continue
        }
        // Before the overdue check: after a restart only the reading still knows a later reset,
        // and a switched account frees the chat before it, even when its reset is unknown.
        if (read) {
          automatic?.collect(id, read)
          await this.holds.attribute(id, this.deps.host, read, this.deps.now())
        }
        this.noteLimitedCut(id, read)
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
        const retryAt = attempt ? attempt.at + 60_000 * 2 ** Math.max(0, attempt.count - 1) : 0
        if (this.holds.ready(id, cut, this.deps.now(), retryAt)) {
          due.push({ id, cut, at: attempt?.at ?? 0 })
        }
      }
      await automatic?.apply()
      // Publish after attribution so account or auth-method moves update loaded chats in the same tick.
      await this.publishScheduled()
      due.sort((a, b) => a.at - b.at || a.cut.resetsAt - b.cut.resetsAt)
      // One at a time, since a cold send can start an agent process; the rest stay due for later
      // passes, so a reset that frees many chats does not start their agents all at once.
      for (const next of due.slice(0, USAGE_LIMIT_CONTINUE_SENDS_PER_PASS)) {
        await this.send(next.id, next.cut)
      }
    } catch (error) {
      this.deps.host.logger.warn('usage-limit continue sweep failed', {
        scope: 'usage-limit-continue',
        error
      })
    } finally {
      this.running = false
      if (this.nextTick !== undefined && !this.disposed) {
        const onlySwitches = this.nextTick
        this.nextTick = undefined
        void this.tick(onlySwitches)
      }
    }
  }

  private send(id: string, cut: Cut): Promise<void> {
    return sendUsageLimitContinue({
      deps: this.deps,
      holds: this.holds,
      cold: this.cold,
      attempts: this.attempts,
      eligible: this.eligible,
      id,
      cut
    })
  }
}
