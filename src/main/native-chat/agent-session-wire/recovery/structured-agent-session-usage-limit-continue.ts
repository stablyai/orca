import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import {
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  switchFreeIdentity as attemptIdentity,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut,
  type SwitchReset
} from './structured-agent-session-usage-limit-chain'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { publishedUsageLimitContinue } from './structured-agent-session-usage-limit-published'
import { usageLimitContinueMutation } from './structured-agent-session-usage-limit-continue-message'
import {
  cancelsCut,
  usageLimitCutContinuable,
  isUsageLimitChatOpen,
  usageLimitCutDisposition,
  type UsageLimitCutDisposition
} from './structured-agent-session-usage-limit-disposition'

/** Sends per 10 s pass; 64 limited chats freed by one reset start over about 5 minutes. */
export const USAGE_LIMIT_CONTINUE_SENDS_PER_PASS = 2

type Cut = HostUsageLimitCut & SwitchReset & { resetsAt: number; turnEndedAt: number }
/** `identity` names the journal's cut, not a reset a switch or room derived: a reading that comes
 *  and goes never clears an unconfirmed send. */
type Attempt = { identity: string; count: number; at: number; unconfirmed?: string }

/** Scheduling is derived from the current cut; only a person's cancellation survives restart. */
export class StructuredAgentSessionUsageLimitContinue {
  private timer: ReturnType<typeof setInterval> | undefined
  private stopSettings: (() => void) | undefined
  private stopAccounts?: () => void
  private stopMembers?: () => void
  private stopCuts?: () => void
  private running = false
  private disposed = false
  private readonly attempts = new Map<string, Attempt>()
  private readonly holds = new UsageLimitAccountHolds()
  private readonly cold: UsageLimitColdCuts
  private readonly told = new Set<(sessionId?: string) => void>()

  /** A chat's (or, with none named, every chat's) continue may have ended without a status publish:
   *  the setting turned, or the chat closed. */
  onDispositionChange(listener: (sessionId?: string) => void): () => void {
    this.told.add(listener)
    return () => this.told.delete(listener)
  }

  constructor(private readonly deps: UsageLimitContinueDeps) {
    this.cold = new UsageLimitColdCuts({ ...deps, logger: deps.host.logger })
  }

  start(): void {
    const { store } = this.deps.host
    for (const [id, member] of store.listOpenMembers()) {
      this.cold.change(id, member)
    }
    this.stopMembers = store.onOpenMembersChanged((changes) => {
      for (const [id, member] of changes) {
        const previous = this.cold.member(id)
        this.cold.change(id, member)
        this.holds.forget(id)
        if (!this.attempts.get(id)?.unconfirmed) {
          this.attempts.delete(id)
        }
        if (previous !== undefined && previous !== member) {
          this.told.forEach((listener) => listener(id))
        }
      }
      this.schedule()
    })
    this.stopCuts = this.deps.observeSavedCutChanges(this.handleChanged)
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
    this.schedule()
  }

  private enabled = (): boolean => this.deps.host.usageLimitAutoContinue?.isEnabled() === true

  /** Only a loaded chat with a cut has a schedule whose state can change; an unknown reset gains
   *  or loses one as the chat's account moves. */
  private async publishScheduled(): Promise<void> {
    for (const id of this.cold.cuts.keys()) {
      if (!this.disposed && this.deps.sessions.has(id)) {
        this.deps.publish(id)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    clearInterval(this.timer)
    this.stopSettings?.()
    this.stopAccounts?.()
    this.stopMembers?.()
    this.stopCuts?.()
    this.cold.clear()
    this.holds.clear()
  }

  handleChanged = (id: string): void => {
    this.cold.invalidate(id)
    this.schedule()
  }

  private schedule(): void {
    if (this.disposed || !this.cold.owing) {
      clearInterval(this.timer)
      this.timer = undefined
    } else if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), 10_000)
      this.timer.unref?.()
    }
  }

  readState = (
    id: string,
    read: HostUsageLimitCut | null
  ): AgentSessionStatusSummary['usageLimitContinue'] => {
    const cut = read && this.holds.withSwitchReset(id, read)
    // A cut Orca can never continue shows only the manual actions, whatever the setting.
    if (!cut || !this.holds.schedulable(id, cut, this.deps.now())) {
      return undefined
    }
    const hold = this.holds.verdict(id, cut, this.deps.now())
    const cancel = this.deps.host.store.getRecord(id)?.usageLimitContinueCancel
    const attempt = this.attempts.get(id)
    const state = cancelsCut(cancel, cut)
      ? 'cancelled'
      : cut.chain >= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT ||
          (attempt?.identity === attemptIdentity(cut) &&
            (attempt.count >= 5 || attempt.unconfirmed))
        ? 'failed'
        : this.eligible(id, cut)
          ? 'scheduled'
          : 'off'
    // An unknown reset has no time to promise, yet fresh room still releases it: say nothing.
    // A relaunch's stand-in reset is no reset at all, so it never reads as "can continue now".
    if (hold.awaitingRoom || (hold.unknownReset && state === 'scheduled')) {
      return undefined
    }
    return publishedUsageLimitContinue(cut, hold, state)
  }

  /** See usageLimitCutDisposition; the cut read as the journal stands now. */
  disposition = async (id: string, turnItemId: string): Promise<UsageLimitCutDisposition> => {
    const read = await this.cold.read(id)
    const cut = read && this.holds.withSwitchReset(id, read)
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
      attempt: cut && attempt?.identity === attemptIdentity(cut)
        ? { ...attempt, unconfirmed: attempt.unconfirmed !== undefined }
        : undefined
    })
  }

  private eligible(id: string, cut: HostUsageLimitCut): cut is Cut {
    return this.continuable(id, cut) && this.holds.schedulable(id, cut, this.deps.now())
  }

  private continuable = (id: string, cut: HostUsageLimitCut): boolean =>
    !this.disposed && usageLimitCutContinuable(this.deps.host, id, cut)

  cancel = (input: { sessionId: string; turnItemId: string; resetsAt: number }): Promise<void> =>
    this.deps.serialize(input.sessionId, async () => {
      const read = await this.cold.read(input.sessionId)
      const cut = read && this.holds.withSwitchReset(input.sessionId, read)
      if (!cut || identity(cut) !== identity(input)) {
        return
      }
      await this.deps.host.store.cancelUsageLimitContinue(input.sessionId, {
        turnItemId: input.turnItemId,
        resetsAt: input.resetsAt
      })
      this.deps.publish(input.sessionId)
    })

  tick = async (): Promise<void> => {
    if (this.running || this.disposed || !this.cold.owing) {
      return
    }
    // Off, nothing is sent, but an account switch still moves when Continue applies.
    this.running = true
    try {
      await this.cold.readUnread()
      await this.publishScheduled()
      this.holds.beginPass(this.deps.now())
      const due: { id: string; cut: Cut; at: number; member: number }[] = []
      for (const [id, read] of [...this.cold.cuts]) {
        const member = this.cold.member(id)
        const current = () => !this.disposed && this.cold.cuts.get(id) === read &&
          this.deps.host.store.openMember(id) === member
        if (member === undefined || !current()) {
          continue
        }
        // Before the overdue check: after a restart only the reading still knows a later reset,
        // and a switched account frees the chat before it, even when its reset is unknown.
        await this.holds.attribute(id, this.deps.host, read, this.deps.now(), current)
        if (!current()) {
          continue
        }
        const cut = this.holds.withSwitchReset(id, read)
        const previous = this.attempts.get(id)
        if (previous && previous.identity !== attemptIdentity(cut)) {
          this.attempts.delete(id)
        }
        const attempt = this.attempts.get(id)
        if (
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
          due.push({ id, cut, at: attempt?.at ?? 0, member })
        }
      }
      due.sort((a, b) => a.at - b.at || a.cut.resetsAt - b.cut.resetsAt)
      // One at a time, since a cold send can start an agent process; the rest stay due for later
      // passes, so a reset that frees many chats does not start their agents all at once.
      for (const next of due.slice(0, USAGE_LIMIT_CONTINUE_SENDS_PER_PASS)) {
        await this.send(next.id, next.cut, next.member)
      }
    } catch (error) {
      this.deps.host.logger.warn('usage-limit continue sweep failed', {
        scope: 'usage-limit-continue',
        error
      })
    } finally {
      this.running = false
      this.schedule()
    }
  }

  private async deferUnchangedCut(id: string, cut: Cut, at: number): Promise<void> {
    const current = await this.cold.read(id)
    // Admission also refuses temporary backlog; yield the next passes without spending a failure.
    const key = attemptIdentity(cut)
    if (this.disposed || this.attempts.get(id)?.unconfirmed) {
      return
    }
    if (current && attemptIdentity(current) === key) {
      this.attempts.set(id, { identity: key, count: this.attempts.get(id)?.count ?? 0, at })
    } else {
      this.attempts.delete(id)
    }
  }

  private async send(id: string, cut: Cut, member: number): Promise<void> {
    const currentMember = () => !this.disposed && this.deps.host.store.openMember(id) === member
    if (!currentMember()) {
      return
    }
    // Earlier sends take time; moved sources resolve again, once per new witness for every chat.
    if (!this.holds.bindingHolds(id, this.deps.host, this.holds.attributionBinding(id))) {
      await this.holds.attribute(id, this.deps.host, cut, this.deps.now(), currentMember)
    }
    // Still moving: yield without spending an attempt; a later pass resolves on settled sources.
    const binding = this.holds.attributionBinding(id)
    if (
      !currentMember() || binding?.runtimeFence === undefined ||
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
    let operationId: string | undefined
    try {
      const mutation = await usageLimitContinueMutation({
        sessionId: id, cut, at, expectedRuntimeFence: runtimeFence
      })
      if (!currentMember()) {
        return
      }
      operationId = mutation.envelope.clientOperationId
      const result = await this.deps.send({
        ...mutation,
        expectedContinuationLaunch: {
          runtimeFence, launchFence, member, executionHostId: this.deps.host.store.hostId,
          cutResetAt: cut.resetFromSwitch ? undefined : cut.resetsAt
        },
        beforeRun: async () => {
          const read = await this.cold.read(id)
          const current = read && this.holds.withSwitchReset(id, read)
          if (
            !currentMember() || !current ||
            attemptIdentity(current) !== attemptIdentity(cut) ||
            !this.eligible(id, current) ||
            !this.holds.bindingHolds(id, this.deps.host, binding) ||
            !this.holds.ready(id, current, this.deps.now())
          ) {
            throw new RestartContinuationSupersededError()
          }
        }
      })
      if (result.ok) {
        return
      }
      if (result.refusal.details?.reason === 'continuationSuperseded') {
        await this.deferUnchangedCut(id, cut, at)
        return
      }
      this.attempts.set(id, result.refusal.details?.reason === 'outcomeUnknown'
        ? { ...attempt, unconfirmed: operationId }
        : attempt)
    } catch (error) {
      if (error instanceof RestartContinuationSupersededError) {
        await this.deferUnchangedCut(id, cut, at)
        return
      }
      // An exception cannot prove the message was refused before acceptance; never send it twice.
      this.attempts.set(
        id,
        error instanceof AgentSessionPreDispatchError ? attempt : { ...attempt, unconfirmed: operationId }
      )
      this.deps.host.logger.warn('automatic continue could not be confirmed', {
        scope: 'usage-limit-continue',
        sessionId: id,
        error
      })
    }
    this.deps.publish(id)
  }
}
