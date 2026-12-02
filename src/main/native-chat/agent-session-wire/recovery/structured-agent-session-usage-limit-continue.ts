import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type {
  UsageLimitContinueDeps,
  UsageLimitContinueEnded
} from './structured-agent-session-usage-limit-continue-deps'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import {
  switchFreeIdentity as attemptIdentity,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { usageLimitContinueMutation } from './structured-agent-session-usage-limit-continue-message'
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

type Cut = HostUsageLimitCut & { resetsAt: number; turnEndedAt: number }
/** A reading that comes and goes never clears an unconfirmed send for the same cut. */
type Attempt = { identity: string; count: number; at: number; unconfirmed?: boolean }

export { readSavedUsageLimitCut } from './structured-agent-session-usage-limit-chain'

/** Scheduling is derived from the current cut; only a person's cancellation survives restart. */
export class StructuredAgentSessionUsageLimitContinue {
  private timer: ReturnType<typeof setInterval> | undefined
  private stopSettings: (() => void) | undefined
  private stopAccounts?: () => void
  private running = false
  private tickAgain = false
  private disposed = false
  private sendingSessionId?: string
  private readonly attempts = new Map<string, Attempt>()
  private readonly holds: UsageLimitAccountHolds
  private readonly cold: UsageLimitColdCuts
  private shown = new Set<string>()
  private readonly told = new Set<(sessionId?: string) => void>()

  /** A chat's (or, with none named, every chat's) continue may have ended without a status publish:
   *  the setting turned, or the chat closed. */
  onDispositionChange(listener: (sessionId?: string) => void): () => void {
    this.told.add(listener)
    return () => this.told.delete(listener)
  }

  constructor(private readonly deps: UsageLimitContinueDeps) {
    this.holds = new UsageLimitAccountHolds(deps.agentHasOpenWork)
    const switchReset = (id: string, cut: HostUsageLimitCut) => this.holds.withSwitchReset(id, cut)
    this.cold = new UsageLimitColdCuts({ ...deps, logger: deps.host.logger, switchReset })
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
        if (!enabled) {
          this.report({ reason: 'disabled', continuingSessionId: this.sendingSessionId })
        }
        this.told.forEach((listener) => listener())
        void this.cold
          .publishLoaded(this.deps.publish)
          .catch((error: unknown) => this.warn('publishing usage-limit schedules failed', error))
      }
    })
  }

  private enabled = (): boolean => this.deps.host.usageLimitAutoContinue?.isEnabled() === true

  private warn(message: string, error: unknown, sessionId?: string): void {
    this.deps.host.logger.warn(message, { scope: 'usage-limit-continue', error, sessionId })
  }

  private report(outcome: UsageLimitContinueEnded): void {
    if (!this.disposed) {
      this.deps.host.onUsageLimitContinueEnded?.(outcome)
    }
  }

  dispose(): void {
    this.disposed = true
    clearInterval(this.timer)
    this.stopSettings?.()
    this.stopAccounts?.()
    this.cold.clear()
    this.attempts.clear()
    this.holds.clear()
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
    this.cold.retain(shown)
    this.holds.retain(shown)
  }

  readState = (
    id: string,
    read: HostUsageLimitCut | null
  ): AgentSessionStatusSummary['usageLimitContinue'] => {
    const cut = read && this.holds.withSwitchReset(id, read)
    const now = this.deps.now()
    // A cut Orca can never continue shows only the manual actions, whatever the setting.
    if (!cut || !this.holds.schedulable(id, cut, now)) {
      return undefined
    }
    return resolvePublishedUsageLimitState({
      cut,
      hold: this.holds.verdict(id, cut, now),
      cancel: this.deps.host.store.getRecord(id)?.usageLimitContinueCancel,
      attempt: this.attempts.get(id),
      isEligible: () => this.continuable(id, cut)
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
  disposition = async (id: string, turnItemId: string): Promise<UsageLimitCutDisposition> =>
    this.cutDisposition(id, turnItemId, await this.cold.read(id, true))

  /** Read the cut once and decide from live settings and attempts when the caller records it. */
  readTurn = async (id: string, turnItemId: string) => {
    const cut = await this.cold.read(id, true)
    return () => ({
      disposition: this.cutDisposition(id, turnItemId, cut),
      state: cut?.turnItemId === turnItemId ? this.readState(id, cut) : undefined
    })
  }

  private cutDisposition(id: string, turnItemId: string, cut: HostUsageLimitCut | null) {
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

  cancel = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> =>
    this.deps.serialize(input.sessionId, async () => {
      const cut = await this.cold.read(input.sessionId, true)
      if (!cut || identity(cut) !== identity(input)) {
        return
      }
      const { sessionId, turnItemId, resetsAt } = input
      await this.deps.host.store.cancelUsageLimitContinue(sessionId, { turnItemId, resetsAt })
      this.report({ sessionId, turnItemId, reason: 'cancelled' })
      this.deps.publish(sessionId)
    })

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
          await this.holds.attribute(id, this.deps.host, read, this.deps.now())
        }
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
      // Publish after attribution so account or auth-method moves update loaded chats in the same tick.
      await this.cold.publishLoaded(this.deps.publish)
      due.sort((a, b) => a.at - b.at || a.cut.resetsAt - b.cut.resetsAt)
      // One at a time, since a cold send can start an agent process; the rest stay due for later
      // passes, so a reset that frees many chats does not start their agents all at once.
      for (const { id, cut } of due.slice(0, USAGE_LIMIT_CONTINUE_SENDS_PER_PASS)) {
        this.sendingSessionId = id
        try {
          await this.send(id, cut)
        } finally {
          this.sendingSessionId = undefined
          if (!this.enabled()) {
            this.report({ reason: 'disabled', sessionId: id, turnItemId: cut.turnItemId })
          }
        }
      }
    } catch (error) {
      this.warn('usage-limit continue sweep failed', error)
    } finally {
      this.running = false
      if (this.tickAgain && !this.disposed) {
        this.tickAgain = false
        void this.tick()
      }
    }
  }

  private async deferUnchangedCut(id: string, cut: Cut, at: number): Promise<void> {
    const current = await this.cold.read(id)
    // Admission also refuses temporary backlog; yield the next passes without spending a failure.
    const key = attemptIdentity(cut)
    if (current && attemptIdentity(current) === key) {
      this.attempts.set(id, { identity: key, count: this.attempts.get(id)?.count ?? 0, at })
    } else {
      this.attempts.delete(id)
    }
  }

  private async send(id: string, cut: Cut): Promise<void> {
    // Earlier sends take time; moved sources resolve again, once per new witness for every chat.
    if (!this.holds.bindingHolds(id, this.deps.host, this.holds.attributionBinding(id))) {
      await this.holds.attribute(id, this.deps.host, cut, this.deps.now())
    }
    // Still moving: yield without spending an attempt; a later pass resolves on settled sources.
    const binding = this.holds.attributionBinding(id)
    if (
      binding?.runtimeFence === undefined ||
      !this.holds.bindingHolds(id, this.deps.host, binding)
    ) {
      await this.deferUnchangedCut(id, cut, this.deps.now())
      return
    }
    // The reading is live: one that arrived during earlier sends holds this one.
    if (!this.holds.ready(id, cut, this.deps.now())) {
      this.deps.publish(id)
      return
    }
    const at = this.deps.now()
    const { runtimeFence, launchFence } = binding
    const attempt: Attempt = {
      identity: attemptIdentity(cut),
      count: (this.attempts.get(id)?.count ?? 0) + 1,
      at
    }
    try {
      const result = await this.deps.send({
        ...(await usageLimitContinueMutation({
          sessionId: id,
          cut,
          at,
          expectedRuntimeFence: runtimeFence
        })),
        expectedContinuationLaunch: { runtimeFence, launchFence },
        beforeRun: async () => {
          const read = await this.cold.read(id)
          const current = read && this.holds.withSwitchReset(id, read)
          if (
            !current ||
            attemptIdentity(current) !== attemptIdentity(cut) ||
            !this.eligible(id, current) ||
            (await this.holds.moveBlocked(id, current)) ||
            !this.holds.bindingHolds(id, this.deps.host, binding) ||
            !this.holds.ready(id, current, this.deps.now())
          ) {
            throw new RestartContinuationSupersededError()
          }
        }
      })
      if (result.ok) {
        this.report({ reason: 'continued', sessionId: id, turnItemId: cut.turnItemId })
        return
      }
      if (result.refusal.details?.reason === 'continuationSuperseded') {
        await this.deferUnchangedCut(id, cut, at)
        return
      }
      this.attempts.set(id, attempt)
    } catch (error) {
      if (error instanceof RestartContinuationSupersededError) {
        await this.deferUnchangedCut(id, cut, at)
        return
      }
      // An exception cannot prove the message was refused before acceptance; never send it twice.
      attempt.unconfirmed = !(error instanceof AgentSessionPreDispatchError)
      this.attempts.set(id, attempt)
      this.warn('automatic continue could not be confirmed', error, id)
    }
    if (attempt.unconfirmed || attempt.count >= 5) {
      this.report({
        sessionId: id,
        turnItemId: cut.turnItemId,
        reason: attempt.unconfirmed ? 'unconfirmed' : 'failed'
      })
    }
    this.deps.publish(id)
  }
}
