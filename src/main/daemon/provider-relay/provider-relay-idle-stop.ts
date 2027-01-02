import type {
  ProviderRelayDetachPolicy,
  ProviderRelayRecord
} from '../protocol/daemon-provider-relay-protocol'
import {
  isProviderRelayKeptLine,
  isProviderRelayQuietLine,
  ProviderRelayOpenWork,
  ProviderRelayWorkReader
} from './provider-relay-work-markers'

import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type { ProviderDetachedJobs } from '../../provider-process/provider-detached-jobs'
import type { ProviderRelayStop } from './provider-relay-detached-cap'

export { readProviderRelayDetachPolicy } from './provider-relay-detach-policy'

/** The marker group of an agent's turns: one blocked on an approval is waiting, not busy. */
const PROVIDER_RELAY_TURN_GROUP = 'turn'

/**
 * Backstop for armed detached relays whose policy asks to never idle-stop
 * (`idleStopMs: null`): without a client attached, one day is the most an ended
 * run's relay may stay pinned and attachable (#103309: real Windows logs showed
 * armed relays alive 141 h, holding whole agent process trees).
 */
const ARMED_DETACHED_MAX_IDLE_MS = 24 * 60 * 60 * 1000

/** Each read starts a process, and after a sleep every relay can fall due at once. */
const jobReadSlots = new PrioritySemaphore(8)

type IdleStopHost = {
  attached: () => boolean
  live: () => boolean
  pendingCount: () => number
  /** Of those, the agent's own requests waiting on the user (approvals). */
  askingCount: () => number
  /** True while a waiting request asks to start this item: it hasn't started running. */
  awaitingStart: (itemId: string) => boolean
  startApprovals: (methods: readonly string[]) => void
  workRequests: (methods: readonly string[]) => void
  /**
   * Lines after the last ack: the app may not have counted them in its open set yet. Null when some
   * are no longer in memory, so what they opened can't be known.
   */
  unacked: () => readonly ProviderRelayRecord[] | null
  stop: () => void
  /** Jobs the agent's tools left running on their own, which the stop would end. */
  detachedJobs?: () => Promise<ProviderDetachedJobs>
  /** Output no app has taken yet: the next launch shows it, so the agent isn't idle-stopped. */
  unread: () => boolean
  /** Idle but for output no app took, or with work it lost count of: the detached cap counts it. */
  idleUnread: () => void
  log: (event: string, details?: Record<string, unknown>) => void
}

/**
 * The user's native-chat idle stop for a detached agent, by the open app's own rule: a running
 * turn, a waiting approval or a background task the agent reports is never idle.
 */
export class ProviderRelayIdleStop {
  /** The app's policy, known from spawn or attach; a detach's own policy replaces it. */
  private policy: ProviderRelayDetachPolicy | null = null
  private reader: ProviderRelayWorkReader | null = null
  private work: ProviderRelayOpenWork | null = null
  private carried: Record<string, string[][]> | null = null
  private carriedTracked = false
  /** What the attached app was handed, followed until it ends: the app may ack an end, then drop. */
  private handed: ProviderRelayOpenWork | null = null
  private ended: Record<string, string[][]> | null = null
  private armed = false
  private lastPending = 0
  /** Busy when last checked: the next agent line starts a fresh window. */
  private waitingForLine = false
  private lastActivityAt = Date.now()
  private timer: ReturnType<typeof setTimeout> | null = null
  private quietNames: ReadonlySet<string> = new Set()
  private forgettable: ReadonlySet<string> | null = null
  /** Armed with a forgettable list: an unread line since the detach isn't on it. Judged as each
   *  line arrives, since the spool moves unread lines to its file, out of reach, at the detach. */
  private keptUnread = false

  constructor(private readonly host: IdleStopHost) {}

  static forRelay(
    relay: {
      readonly live: boolean
      readonly attachedClientId: string | null
      readonly pending: {
        readonly size: number
        readonly working: { readonly size: number }
        workMethods: ReadonlySet<string>
        setStartMethods: (methods: readonly string[]) => void
        awaitingStart: (itemId: string) => boolean
      }
      stoppedBy: ProviderRelayStop
      close: () => Promise<unknown>
    },
    options: {
      relayId: string
      log?: (event: string, details?: Record<string, unknown>) => void
      onIdleUnread?: () => void
      managed: { detachedJobs?: () => Promise<ProviderDetachedJobs> }
    },
    unacked: () => readonly ProviderRelayRecord[] | null
  ): ProviderRelayIdleStop {
    return new ProviderRelayIdleStop({
      attached: () => relay.attachedClientId !== null,
      live: () => relay.live,
      // Held approvals, and the app's own work requests (an ACP turn) the agent hasn't answered.
      pendingCount: () => relay.pending.size + relay.pending.working.size,
      askingCount: () => relay.pending.size,
      awaitingStart: (itemId) => relay.pending.awaitingStart(itemId),
      startApprovals: (methods) => relay.pending.setStartMethods(methods),
      workRequests: (methods) => {
        relay.pending.workMethods = new Set(methods)
      },
      unacked,
      unread: () => {
        const lines = unacked()
        return lines === null || lines.length > 0
      },
      idleUnread: () => options.onIdleUnread?.(),
      detachedJobs: options.managed.detachedJobs,
      stop: () => {
        relay.stoppedBy = 'idle'
        void relay.close().catch(() => {})
      },
      log: (event, details) => options.log?.(event, { relayId: options.relayId, ...details })
    })
  }

  /** Armed by a detach that said what is open; a detach without (work unknown) is never idle-stopped. */
  get tracking(): boolean {
    return this.armed
  }

  private workingPendingCount(): number {
    return Math.max(0, this.host.pendingCount() - this.host.askingCount())
  }

  /**
   * Tracked, but it lost count of the work (lines it never saw, or too many tasks), or only holds
   * unendable work whose completion the daemon cannot observe, and nothing endable is open or
   * running: the detached cap bounds it as it does unknown work.
   */
  get unaccounted(): boolean {
    if (!this.armed || !this.work || this.workingPendingCount() > 0) {
      return false
    }
    if (!this.work.unaccounted && !this.work.knownBusy) {
      return false
    }
    return this.reader ? !this.reader.hasEndable(this.work) : !this.work.knownBusy
  }

  /**
   * Tracked, and waiting on an approval with nothing else running: a turn blocked on it isn't busy,
   * but a running command or background task, or a request of the app's own (a turn), is. The
   * detached cap bounds it.
   */
  get onlyWaiting(): boolean {
    const asking = this.host.askingCount()
    return (
      asking > 0 &&
      this.armed &&
      this.work !== null &&
      !this.work.unaccounted &&
      this.host.pendingCount() === asking &&
      !this.work.openOutside(PROVIDER_RELAY_TURN_GROUP, (itemId) => this.host.awaitingStart(itemId))
    )
  }

  get unread(): boolean {
    return this.host.unread()
  }

  /** Tracked, with no work open and no approval waiting: only unread output could have held it. */
  get finished(): boolean {
    return this.armed && this.work !== null && !this.work.busy && this.host.pendingCount() === 0
  }

  /** Waits for a slot, then reads only if the caller still wants the answer. */
  async detachedJobs(wanted: () => boolean): Promise<ProviderDetachedJobs> {
    const release = await jobReadSlots.acquire(0)
    try {
      return wanted() ? ((await this.host.detachedJobs?.()) ?? 'none') : 'unknown'
    } finally {
      release()
    }
  }

  /** Learned at spawn or attach, for a stream that drops without a detach of its own. */
  configure(policy: ProviderRelayDetachPolicy | null): void {
    if (policy) {
      this.adopt(policy)
    }
  }

  /**
   * The window starts now. Only a detach that says what is open can stop the agent: its open set,
   * plus what the lines it hadn't acked yet open or close, is the work. Call before the spool
   * moves those lines to its file.
   */
  arm(policy: ProviderRelayDetachPolicy | null): void {
    if (policy) {
      this.adopt(policy)
    }
    this.work = policy?.open ? this.openWorkAtDetach(policy.open) : null
    const forgettable = this.forgettable
    if (forgettable) {
      const lines = this.host.unacked()
      this.keptUnread =
        lines === null || lines.some(({ line }) => isProviderRelayKeptLine(line, forgettable))
    }
    this.armed = this.work !== null
    this.lastPending = this.workingPendingCount()
    this.host.log('relay-detached', { armed: this.armed, busy: this.work?.busy ?? null })
    this.waitingForLine = false
    this.lastActivityAt = Date.now()
    this.schedule(this.armed ? (this.policy?.idleStopMs ?? ARMED_DETACHED_MAX_IDLE_MS) : null)
  }

  /** The work open when an app attached, which it can't see yet; null when none was tracked. */
  carriedWork(): {
    openWork?: Record<string, string[][]>
    endedWork?: Record<string, string[][]>
    openWorkTracked?: true
  } {
    return {
      ...(this.carried ? { openWork: this.carried } : {}),
      ...(this.ended ? { endedWork: this.ended } : {}),
      ...(this.carried && this.carriedTracked ? { openWorkTracked: true as const } : {})
    }
  }

  disarm(): void {
    // A takeover or a dropped stream hands on what the last app was handed and hasn't ended since.
    const prior = this.carried
    const unread = prior && this.reader ? this.reader.endable(prior, false) : {}
    this.carriedTracked = this.work !== null
    this.carried = this.work?.keys(true) ?? (prior && { ...unread, ...this.handed?.keys() })
    // Only work a marker can end is followed; the rest stays carried as it is.
    const readable = this.carried && (this.reader?.endable(this.carried) ?? this.carried)
    const handed = readable && Object.values(readable).some((keys) => keys.length > 0)
    this.handed = handed && readable ? new ProviderRelayOpenWork(readable) : null
    // Ends are handed to one app: a window that tracked nothing (a dropped stream, a takeover)
    // passes none on, since that app may have acked them already.
    this.ended = this.work?.endedKeys() ?? null
    this.armed = false
    this.lastPending = 0
    this.waitingForLine = false
    this.work = null
    this.clearTimer()
  }

  /** A transport-only line the policy names: neither forwarded, spooled nor counted as activity. */
  quiet(line: string): boolean {
    return isProviderRelayQuietLine(line, this.quietNames)
  }

  /** Called for every stdout line; attached it reads lines only while handed work is open. */
  observeAgentLine(line: string): void {
    this.lastActivityAt = Date.now()
    if (this.armed && this.forgettable && !this.keptUnread) {
      this.keptUnread = isProviderRelayKeptLine(line, this.forgettable)
    }
    if (this.armed && this.work && this.reader) {
      let changed = false
      for (const change of this.reader.read(line)) {
        this.work.apply(change)
        changed = true
      }
      const pending = this.workingPendingCount()
      const pendingDropped = this.lastPending > 0 && pending === 0
      this.lastPending = pending
      // Lost count of, left with only unendable work, or only waiting on an approval: cap counts it.
      const waiting = this.host.askingCount() > 0 && this.onlyWaiting
      if (((changed || pendingDropped) && this.unaccounted) || waiting) {
        this.host.idleUnread()
      }
    } else if (this.handed && this.reader) {
      // Only ends matter: the app's own view (replayed from its cursor) holds what started since.
      for (const change of this.reader.read(line, 'carried')) {
        this.handed.apply(change)
      }
      if (!this.handed.busy) {
        this.handed = null
      }
    }
    // Only an agent line can end a detached chat's work, so a busy one waits for it, not a timer.
    if (this.armed && this.waitingForLine) {
      this.waitingForLine = false
      this.schedule(this.policy?.idleStopMs ?? ARMED_DETACHED_MAX_IDLE_MS)
    }
  }

  private adopt(policy: ProviderRelayDetachPolicy): void {
    if (JSON.stringify(policy.markers) !== JSON.stringify(this.policy?.markers)) {
      this.reader = new ProviderRelayWorkReader(policy.markers)
    }
    this.policy = policy
    this.quietNames = new Set(policy.quiet ?? [])
    this.forgettable = policy.forgettable ? new Set(policy.forgettable) : null
    this.host.workRequests(policy.workRequests ?? [])
    this.host.startApprovals(policy.startApprovals ?? [])
  }

  /** Unread output an app may need back: lines named forgettable (or replies) don't count. */
  private unreadKept(): boolean {
    return this.forgettable ? this.keptUnread : this.host.unread()
  }

  private openWorkAtDetach(open: Record<string, string[][]>): ProviderRelayOpenWork {
    const work = new ProviderRelayOpenWork(open)
    const unacked = this.host.unacked()
    // Re-applying a line the app already counted is harmless; missing one is not.
    if (unacked === null) {
      work.overflow()
    }
    for (const { line } of unacked ?? []) {
      this.reader?.read(line).forEach((change) => work.apply(change))
    }
    return work
  }

  private schedule(delayMs: number | null): void {
    this.clearTimer()
    if (delayMs === null) {
      return
    }
    this.timer = setTimeout(() => this.check(), delayMs)
    this.timer.unref?.()
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  check(): void {
    this.timer = null
    const policy = this.policy
    if (!this.armed || !this.work || !policy) {
      return
    }
    // A policy that opts out of idle-stop still gets the armed-detached backstop (#103309).
    const idleMs = policy.idleStopMs ?? ARMED_DETACHED_MAX_IDLE_MS
    const quietFor = Date.now() - this.lastActivityAt
    if (quietFor < idleMs) {
      this.schedule(idleMs - quietFor)
      return
    }
    if (!this.host.live() || this.host.attached()) {
      return
    }
    if (this.work.busy || this.host.pendingCount() > 0) {
      this.waitingForLine = true
      if (this.unaccounted || this.onlyWaiting) {
        // Counted by the detached cap, as unknown work is; only running work isn't.
        this.host.idleUnread()
      }
      return
    }
    // Only an attach takes it; the detached cap bounds how long it waits.
    if (this.unreadKept()) {
      this.host.log('relay-idle-unread', { quietMs: quietFor })
      this.host.idleUnread()
      return
    }
    void this.stopUnlessJobRuns(idleMs)
  }

  private async stopUnlessJobRuns(idleStopMs: number): Promise<void> {
    const { work, lastActivityAt } = this
    const jobs = await this.detachedJobs(
      () => this.armed && this.work === work && this.lastActivityAt === lastActivityAt
    )
    // Attached, ended or detached afresh meanwhile: that owns what happens next.
    if (!this.armed || this.work !== work) {
      return
    }
    if (jobs !== 'none' || this.lastActivityAt !== lastActivityAt) {
      this.schedule(idleStopMs)
      return
    }
    this.armed = false
    this.host.log('relay-idle-stop', { quietMs: Date.now() - lastActivityAt })
    this.host.stop()
  }
}
