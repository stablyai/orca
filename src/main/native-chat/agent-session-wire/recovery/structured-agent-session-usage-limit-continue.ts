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
import { runBotFallbackSweepPass } from '../../../bots/bot-usage-limit-fallback'
import { isSignedOutContinueAllowed } from '../../../providers/accounts/automatic-switch-onward'
import {
  sendUsageLimitContinue,
  type UsageLimitContinueSendCut as Cut,
  type UsageLimitTrackedAttempt as Attempt
} from './structured-agent-session-usage-limit-send'
import {
  isUsageLimitChatOpen,
  isUsageLimitCutBlocked,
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
    let prev = `${this.enabled()}:${this.deps.host.usageLimitAutoContinue?.isAutomaticAccountSwitchingOn?.() === true}`
    this.stopSettings = this.deps.host.usageLimitAutoContinue?.subscribe(() => {
      const enabled = this.enabled()
      const next = `${enabled}:${this.deps.host.usageLimitAutoContinue?.isAutomaticAccountSwitchingOn?.() === true}`
      if (next !== prev) {
        if (prev.startsWith('true:') !== enabled) {
          this.told.forEach((listener) => listener())
        }
        prev = next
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
    ;[this.limitedProviders, this.cold, this.attempts, this.holds].forEach((c) => c.clear())
    this.deps.botFallback?.clear()
  }

  private noteLimitedCut(id: string, read: HostUsageLimitCut | null): boolean {
    const blocked = isUsageLimitCutBlocked(this.holds, id, read, this.deps.now())
    if (!this.disposed) {
      this.limitedProviders.noteCut(id, blocked, this.deps.host.store)
    }
    return blocked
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
    ;[this.limitedProviders, this.cold, this.holds].forEach((s) => s.retain(shown))
    this.deps.botFallback?.retain(shown)
  }

  readState = (
    id: string,
    read: HostUsageLimitCut | null
  ): AgentSessionStatusSummary['usageLimitContinue'] => {
    this.noteLimitedCut(id, read?.signedOut ? null : read)
    const cut = read && !read.signedOut ? this.holds.withSwitchReset(id, read) : null
    // A cut Orca can never continue shows only the manual actions, whatever the setting.
    if (!cut || !this.holds.schedulable(id, cut, this.deps.now())) {
      return undefined
    }
    const now = this.deps.now()
    const hold = this.holds.verdict(id, cut, now)
    const record = this.deps.host.store.getRecord(id)
    const published = resolvePublishedUsageLimitState({
      cut,
      hold,
      cancel: record?.usageLimitContinueCancel,
      attempt: this.attempts.get(id),
      isEligible: () => this.eligible(id, cut)
    })
    const auto = this.deps.host.usageLimitAutoContinue
    const canSwitch =
      cut.chain === 0 && published?.state === 'scheduled' && !published.limitedAccount
    const earlier =
      canSwitch && !hold.unknownReset && record?.location.wslDistro === null
        ? auto?.earliestSwitchResetAt?.(record, now, cut.turnEndedAt)
        : undefined
    return earlier && earlier > now && earlier < (published!.continueAt ?? published!.resetsAt)
      ? { ...published!, switchResetAt: earlier }
      : published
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
    const cut = await this.cold.read(id, true).then((read) => (read?.signedOut ? null : read))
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
    !this.disposed &&
    usageLimitCutContinuable(this.deps.host, id, cut) &&
    isSignedOutContinueAllowed(this.deps.host, id, cut)

  private updateCancel = (
    input: { sessionId: string; turnItemId: string; resetsAt: number },
    write: (id: string, cut: { turnItemId: string; resetsAt: number }) => Promise<unknown>,
    allowSwitch = false
  ): Promise<void> =>
    this.deps.serialize(input.sessionId, async () => {
      const read = await this.cold.read(input.sessionId, true)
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
    return this.updateCancel(input, this.deps.host.store.cancelUsageLimitContinue).finally(() =>
      this.cancelling.delete(key)
    )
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
      const automatic = this.deps.beginAccountSwitch?.(
        () => !this.disposed,
        (id, cut) => this.cancelling.has(JSON.stringify([id, identity(cut)]))
      )
      const blockedIds: string[] = []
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
        if (this.noteLimitedCut(id, read?.signedOut ? null : read)) {
          blockedIds.push(id)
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
      await automatic?.apply()
      const switched = await runBotFallbackSweepPass(
        this.deps.botFallback,
        blockedIds,
        this.limitedProviders,
        this.cold,
        this.holds,
        this.deps.now
      )
      // Publish after attribution so account or auth-method moves update loaded chats in the same tick.
      await this.publishScheduled()
      const readyDue = due
        .filter((entry) => !switched.has(entry.id))
        .sort((a, b) => a.at - b.at || a.cut.resetsAt - b.cut.resetsAt)
      // One at a time, since a cold send can start an agent process; the rest stay due for later
      // passes, so a reset that frees many chats does not start their agents all at once.
      for (const next of readyDue.slice(0, USAGE_LIMIT_CONTINUE_SENDS_PER_PASS)) {
        await sendUsageLimitContinue({
          deps: this.deps,
          holds: this.holds,
          cold: this.cold,
          attempts: this.attempts,
          eligible: this.eligible,
          id: next.id,
          cut: next.cut
        })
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
}
