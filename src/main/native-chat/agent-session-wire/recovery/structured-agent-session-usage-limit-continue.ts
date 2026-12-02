import type {
  ContinueCut,
  UsageLimitContinueDeps
} from './structured-agent-session-usage-limit-continue-deps'
import {
  recordUsageLimitContinueCut as recordCut,
  republishLoadedUsageLimitCuts as republishCuts,
  retainUsageLimitShownCuts as retainShownCuts,
  watchUsageLimitAutoContinueSetting as watchSetting
} from './structured-agent-session-usage-limit-continue-record'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import {
  switchFreeIdentity as attemptIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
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
  type UsageLimitContinueAttempt,
  type UsageLimitCutDisposition
} from './structured-agent-session-usage-limit-disposition'

/** Sends per 10 s pass; 64 limited chats freed by one reset start over about 5 minutes. */
export const USAGE_LIMIT_CONTINUE_SENDS_PER_PASS = 2

type Cut = HostUsageLimitCut & { resetsAt: number; turnEndedAt: number }
/** `identity` names the journal's cut: a reading that comes and goes never clears an unconfirmed send. */
type Attempt = UsageLimitContinueAttempt & { at: number }

/** Scheduling is derived from the current cut; only a person's cancellation survives restart. */
export class StructuredAgentSessionUsageLimitContinue {
  private timer: ReturnType<typeof setInterval> | undefined
  private stopSettings: (() => void) | undefined
  private stopAccounts?: () => void
  private running = false
  private tickAgain = false
  private disposed = false
  private readonly attempts = new Map<string, Attempt>()
  private readonly holds: UsageLimitAccountHolds
  private readonly cold: UsageLimitColdCuts
  /** The record writes cancel and resume both go through; built once from `deps`. */
  private readonly records: Parameters<typeof recordCut>[0]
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
    this.records = { serialize: deps.serialize, cold: this.cold, publish: deps.publish }
  }

  start(): void {
    // Seeded, so a chat closed before the first sweep is still told closed.
    this.shown = new Set(openUsageLimitChats(this.deps.host.store))
    this.timer = setInterval(() => void this.tick(), 10_000)
    this.timer.unref?.()
    // A newly selected saved account can free a held chat at once.
    this.stopAccounts = this.deps.host.usageLimitAutoContinue?.subscribeAccounts?.(
      () => void this.tick()
    )
    const settings = this.deps.host.usageLimitAutoContinue
    this.stopSettings =
      settings &&
      watchSetting({
        settings,
        isEnabled: () => this.enabled(),
        changed: () => this.told.forEach((listener) => listener()),
        republish: () => this.publishScheduled(),
        logger: this.deps.host.logger
      })
  }

  private enabled = (): boolean => this.deps.host.usageLimitAutoContinue?.isEnabled() === true

  /** Only a loaded chat with a cut has a schedule whose state can change. */
  private publishScheduled = (): Promise<void> =>
    republishCuts({ sessions: this.deps.sessions, publish: this.deps.publish }, this.cold)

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

  /** Drops what the sweep keeps for chats no longer open; a chat closed before it loaded still
   *  has no status publish, so say its continue ended here. */
  private retainShown(visible: readonly string[]): void {
    this.shown = retainShownCuts(
      this.shown,
      visible,
      this.told,
      this.attempts,
      this.cold,
      this.holds
    )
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

  /** A person's "Don't continue at <time>" for this cut. */
  cancel = (input: ContinueCut): Promise<void> =>
    recordCut(this.records, input, (id, cut) =>
      this.deps.host.store.cancelUsageLimitContinue(id, cut)
    )
  /** Withdraws that cancel, so the host schedules the same cut again where it still can. */
  resume = (input: ContinueCut): Promise<void> =>
    recordCut(this.records, input, (id, cut, resetFromSwitch) =>
      this.deps.host.store.resumeUsageLimitContinue(id, { ...cut, resetFromSwitch })
    )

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
        // Before the overdue check: after a restart only the reading still knows a later reset.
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
      await this.publishScheduled()
      due.sort((a, b) => a.at - b.at || a.cut.resetsAt - b.cut.resetsAt)
      // One at a time: a cold send starts an agent process, so many freed chats don't all start at once.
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
      this.attempts.set(
        id,
        error instanceof AgentSessionPreDispatchError ? attempt : { ...attempt, unconfirmed: true }
      )
      const warn = this.deps.host.logger.warn
      warn('automatic continue unconfirmed', {
        scope: 'usage-limit-continue',
        sessionId: id,
        error
      })
    }
    this.deps.publish(id)
  }
}
