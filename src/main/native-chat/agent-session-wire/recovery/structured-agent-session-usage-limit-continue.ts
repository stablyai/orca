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

/** Sessions a host may be resuming at once: the cap a fleet waits behind, held until each resumed
 *  turn has finished (not merely begun). A handful resumes in one pass; a large fleet starts across
 *  later passes instead of all at once. */
export const USAGE_LIMIT_CONTINUE_MAX_RESUMING = 2

/** Longest a resume slot is held when its turn never reports an end (or the chat closes without
 *  one), so a stuck turn cannot stall the fleet. Long enough to cover a normal resumed turn, short
 *  enough to bound the delay for a pathological one. */
export const USAGE_LIMIT_CONTINUE_MAX_RESUME_HOLD_MS = 15 * 60_000

export { readSavedUsageLimitCut } from './structured-agent-session-usage-limit-chain'

/** Scheduling is derived from the current cut; only a person's cancellation survives restart. */
export class StructuredAgentSessionUsageLimitContinue {
  private timer: ReturnType<typeof setInterval> | undefined
  private stopSettings: (() => void) | undefined
  private stopAccounts?: () => void
  private running = false
  private tickAgain = false
  private disposed = false
  private readonly attempts = new Map<string, Attempt>()
  private readonly cancelling = new Set<string>()
  private readonly holds: UsageLimitAccountHolds
  private readonly cold: UsageLimitColdCuts
  private shown = new Set<string>()
  private readonly limitedProviders: UsageLimitProviderTracker
  private readonly told = new Set<(sessionId?: string) => void>()
  /** Sessions whose resume is in flight, by the fence of the turn they resumed and when it began. */
  private readonly resuming = new Map<string, { at: number; fence: number }>()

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
    let enabled = this.enabled()
    this.stopSettings = this.deps.host.usageLimitAutoContinue?.subscribe(() => {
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
    this.limitedProviders.clear()
    this.cold.clear()
    this.attempts.clear()
    this.resuming.clear()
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
    for (const id of [...this.attempts.keys()].filter((id) => !shown.has(id))) {
      this.attempts.delete(id)
    }
    for (const id of [...this.resuming.keys()].filter((id) => !shown.has(id))) {
      this.resuming.delete(id)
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

  tick = async (): Promise<void> => {
    if (this.running || this.disposed) {
      this.tickAgain ||= !this.disposed
      return
    }
    // Off, nothing is sent, but an account switch still moves when Continue applies.
    this.running = true
    try {
      const visible = openUsageLimitChats(this.deps.host.store)
      this.retainShown(visible)
      await this.cold.readUnread(visible)
      this.holds.beginPass(this.deps.now())
      const automatic = this.deps.beginAccountSwitch?.(
        () => !this.disposed,
        (id, cut) => this.cancelling.has(JSON.stringify([id, identity(cut)]))
      )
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
      // Admit at most the cap, oldest cut first; a slot is held until its resumed turn has actually
      // finished (not merely begun), so a fleet's running agents stay bounded instead of piling up.
      await this.releaseFinishedResumes()
      const pending = due.filter(({ id }) => !this.resuming.has(id))
      const room = USAGE_LIMIT_CONTINUE_MAX_RESUMING - this.resuming.size
      if (pending.length > 0 && this.deps.memoryLevel?.() === 'critical') {
        this.noteDeferred('memory-pressure')
      } else {
        for (const next of pending.slice(0, room)) {
          const fence = await this.send(next.id, next.cut)
          if (fence !== undefined) {
            this.resuming.set(next.id, { at: this.deps.now(), fence })
          }
        }
        if (pending.length > room) {
          this.noteDeferred('resume-cap')
        }
      }
    } catch (error) {
      this.deps.host.logger.warn('usage-limit continue sweep failed', {
        scope: 'usage-limit-continue',
        error
      })
    } finally {
      this.running = false
      if (this.tickAgain && !this.disposed) {
        this.tickAgain = false
        void this.tick()
      }
    }
  }

  private send(id: string, cut: Cut): Promise<number | undefined> {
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

  /** Releases a resume slot once its resumed turn has finished, or its max hold time has passed. */
  private async releaseFinishedResumes(): Promise<void> {
    const now = this.deps.now()
    for (const [id, held] of this.resuming) {
      if (now - held.at >= USAGE_LIMIT_CONTINUE_MAX_RESUME_HOLD_MS) {
        this.resuming.delete(id)
      } else if (!(await this.deps.agentHasOpenWork?.(id, held.fence).catch(() => false))) {
        // The turn at `fence` has no more work (it ended or was superseded), or the read threw.
        this.resuming.delete(id)
      }
    }
  }

  /** Report why sessions stay parked: the in-flight cap, or host memory pressure. */
  private noteDeferred(reason: 'resume-cap' | 'memory-pressure'): void {
    this.deps.host.logger.warn('usage-limit deferred', { scope: 'usage-limit-continue', reason })
  }
}
