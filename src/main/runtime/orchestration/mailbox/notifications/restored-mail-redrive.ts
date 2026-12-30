// Mail restored across a restart is offered to its chats a few at a time from one timer, so recovery
// never admits a pass per mailbox at once however many mailboxes are owed.

import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isHostShuttingDown } from '../../../../host/host-shutdown-state'
import {
  canResumeEvictedIdleChat,
  canWakeRestartHeldBotChat
} from '../structured-pointer/restored-mail-admission'
import { RestoredMailStageQueue, type RestoredMailEntry } from './restored-mail-stage-queue'

/** When a mailbox is asked: once the chat host is up, then while its chat's lease reconciles. */
export const RESTORED_MAIL_RECHECK_MS = [2_000, 10_000, 30_000, 60_000]
/** Chat mailboxes offered per tick, max unfinished deliveries, and the gap between ticks while more are due. */
export const RESTORED_MAIL_BATCH = 8
export const RESTORED_MAIL_MAX_IN_FLIGHT = RESTORED_MAIL_BATCH
export const RESTORED_MAIL_TICK_MS = 500
/** Mailboxes checked per tick: ones no chat owns take no offer, but each check reads the database. */
export const RESTORED_MAIL_MAX_CHECKS = 256
const RESTORED_MAIL_MAX_CONSECUTIVE_PROBE_ERRORS = 3

/** `resumable`: idle-evicted, so recovery may start it. `cold`: a chat owns the mailbox, but recovery may
 *  not start its agent. `none`: no chat owns it. `no-host`: no chat host yet; paced like a
 *  chat's, so a host that comes up still finds the waiting ones' `settles` and `taken`. */
export type RestoredChatAgent = 'running' | 'resumable' | 'unknown' | 'cold' | 'none' | 'no-host'

export class RestoredMailRedrive {
  private readonly stages = RESTORED_MAIL_RECHECK_MS.map(() => new RestoredMailStageQueue())
  /** Each mailbox's current entry: a replaced one left in a stage is passed over. */
  private readonly queued = new Map<string, RestoredMailEntry>()
  private readonly inFlight = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerAt: number | undefined
  private ticking = false
  private generation = 0
  private probeErrorWarned = false
  private consecutiveProbeErrors = 0

  constructor(
    private readonly deps: {
      agent: (handle: string) => RestoredChatAgent
      /** `ordinary`: the mailbox may hold new mail, which must not be held as restored mail is. */
      deliver: (handle: string, ordinary: boolean) => void | Promise<void>
      stopped: () => boolean
      now?: () => number
    }
  ) {}

  /** Offers these mailboxes from now; one already waiting starts over, now that more may be known. */
  start(handles: Iterable<string>, settling?: ReadonlySet<string>): void {
    if (this.isStopped()) {
      this.clearPending()
      return
    }
    const dueAt = this.now() + RESTORED_MAIL_RECHECK_MS[0]
    for (const handle of handles) {
      if (!this.inFlight.has(handle)) {
        const waiting = this.queued.get(handle)
        const settles = settling?.has(handle) || waiting?.settles === true
        this.push(0, { handle, dueAt, settles, taken: waiting?.taken === true })
      }
    }
    this.arm()
  }

  /** An ordinary delivery took the whole mailbox. Its offer stays: only that lifts an idle-evicted
   *  chat's restart hold. Any other chat must not have the new mail held as restored. */
  taken(handle: string): void {
    const entry = this.queued.get(handle)
    if (entry) {
      entry.taken = true
    }
  }

  delivering(handle: string): boolean {
    return this.inFlight.has(handle)
  }

  private push(stage: number, entry: RestoredMailEntry): void {
    this.queued.set(entry.handle, entry)
    this.stages[stage].push(entry)
  }

  stop(): void {
    this.clearPending()
  }

  get pending(): number {
    return this.queued.size + this.inFlight.size
  }

  get active(): number {
    return this.inFlight.size
  }

  private now(): number {
    try {
      return (this.deps.now ?? Date.now)()
    } catch {
      return Date.now()
    }
  }

  private isStopped(): boolean {
    try {
      return this.deps.stopped()
    } catch {
      return true
    }
  }

  private probe(handle: string, gen: number): RestoredChatAgent | 'error' {
    try {
      const agent = this.deps.agent(handle)
      if (this.generation === gen) {
        this.consecutiveProbeErrors = 0
      }
      return agent
    } catch (error) {
      if (this.generation === gen && !this.isStopped()) {
        this.consecutiveProbeErrors++
        if (!this.probeErrorWarned) {
          this.probeErrorWarned = true
          try {
            console.warn('[orchestration] skipped restored chat mail probe after error', {
              handle,
              error
            })
          } catch {
            // A broken stderr must not turn a logged fault into an uncaught timer exception.
          }
        }
      }
      return 'error'
    }
  }

  private clearPending(): void {
    this.generation++
    this.probeErrorWarned = false
    this.consecutiveProbeErrors = 0
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
      this.timerAt = undefined
    }
    for (const queue of this.stages) {
      queue.clear()
    }
    this.queued.clear()
  }

  /** The stage whose oldest mailbox is due first, and that mailbox. */
  private next(): { stage: number; entry: RestoredMailEntry } | null {
    let next: { stage: number; entry: RestoredMailEntry } | null = null
    for (const [stage, queue] of this.stages.entries()) {
      let entry = queue.peek()
      while (entry && this.queued.get(entry.handle) !== entry) {
        queue.shift()
        entry = queue.peek()
      }
      if (entry && (!next || entry.dueAt < next.entry.dueAt)) {
        next = { stage, entry }
      }
    }
    return next
  }

  private arm(): void {
    if (this.isStopped()) {
      this.clearPending()
      return
    }
    if (this.ticking || this.inFlight.size >= RESTORED_MAIL_MAX_IN_FLIGHT) {
      return
    }
    const next = this.next()
    if (!next) {
      return
    }
    const now = this.now()
    const wait = Math.max(RESTORED_MAIL_TICK_MS, next.entry.dueAt - now)
    const fireAt = now + wait
    if (this.timer !== undefined) {
      if (this.timerAt !== undefined && this.timerAt <= fireAt) {
        return
      }
      clearTimeout(this.timer)
    }
    this.timerAt = fireAt
    this.timer = setTimeout(() => this.tick(), wait)
    this.timer.unref?.()
  }

  private launch(handle: string, ordinary: boolean): void {
    this.inFlight.add(handle)
    let pending: Promise<void> | undefined
    try {
      const result = this.deps.deliver(handle, ordinary)
      if (result && typeof result.then === 'function') {
        pending = Promise.resolve(result)
      }
    } catch {
      this.finish(handle)
      return
    }
    if (pending) {
      void pending.catch(() => undefined).finally(() => this.finish(handle))
      return
    }
    this.finish(handle)
  }

  private finish(handle: string): void {
    this.inFlight.delete(handle)
    if (this.isStopped()) {
      this.clearPending()
      return
    }
    this.arm()
  }

  private tick(): void {
    this.timer = undefined
    this.timerAt = undefined
    if (this.isStopped()) {
      this.clearPending()
      return
    }
    this.ticking = true
    try {
      const now = this.now()
      let offered = 0
      for (
        let checked = 0;
        checked < RESTORED_MAIL_MAX_CHECKS &&
        offered < RESTORED_MAIL_BATCH &&
        this.inFlight.size < RESTORED_MAIL_MAX_IN_FLIGHT;
        checked++
      ) {
        if (this.isStopped()) {
          this.clearPending()
          return
        }
        const next = this.next()
        if (!next || next.entry.dueAt > now) {
          break
        }
        const { stage, entry } = next
        this.stages[stage].shift()
        const gen = this.generation
        const agent = this.probe(entry.handle, gen)
        if (this.isStopped()) {
          this.clearPending()
          return
        }
        if (this.generation !== gen) {
          return
        }
        if (agent === 'error') {
          this.queued.delete(entry.handle)
          if (this.consecutiveProbeErrors >= RESTORED_MAIL_MAX_CONSECUTIVE_PROBE_ERRORS) {
            this.clearPending()
            return
          }
          // Yield after a synchronous probe fault so a locked DB cannot block a full batch on main.
          break
        }
        if (agent === 'none') {
          this.queued.delete(entry.handle)
          continue
        }
        offered++
        if ((agent === 'unknown' || agent === 'no-host') && stage + 1 < this.stages.length) {
          this.push(stage + 1, { ...entry, dueAt: now + RESTORED_MAIL_RECHECK_MS[stage + 1] })
          continue
        }
        this.queued.delete(entry.handle)
        if (
          agent === 'running' ||
          agent === 'resumable' ||
          (agent !== 'no-host' && entry.settles && !entry.taken)
        ) {
          this.launch(entry.handle, entry.taken && agent !== 'resumable')
        }
      }
    } finally {
      this.ticking = false
      this.arm()
    }
  }
}

/** A delivery can start an agent and recovery must start none: a chat gets restored mail only once its
 *  agent is proven running (attached here, or its lease reconciled as live), and admission refuses it
 *  again if the agent is gone by then. Host presence and shutdown are checked before target resolution. */
export function createRuntimeRestoredMailRedrive(deps: {
  hasDb: () => boolean
  closedForQuit: () => boolean
  resolveTarget: (handle: string) => { sessionId: string } | null
  deliver: (handle: string, ordinary: boolean) => void | Promise<void>
  now?: () => number
}): RestoredMailRedrive {
  return new RestoredMailRedrive({
    agent: (handle): RestoredChatAgent => {
      if (isHostShuttingDown()) {
        return 'none'
      }
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return 'no-host'
      }
      const sessionId = deps.resolveTarget(handle)?.sessionId
      if (sessionId === undefined) {
        return 'none'
      }
      if (host.reads.agentRunning(sessionId)) {
        return 'running'
      }
      if (canResumeEvictedIdleChat(host, sessionId, handle)) {
        return 'resumable'
      }
      if (canWakeRestartHeldBotChat(host, sessionId)) {
        return 'running'
      }
      const lease = host.deps.store.getRecord(sessionId)?.lease
      if (!lease || lease.ownerProcess === null || lease.claimStatus === 'released') {
        return 'cold'
      }
      // A saved process identity proves nothing until reconciliation has checked it.
      return lease.unreconciled || lease.handoffStage !== null || lease.claimStatus !== 'live'
        ? 'unknown'
        : 'running'
    },
    deliver: deps.deliver,
    stopped: () => deps.closedForQuit() || !deps.hasDb() || isHostShuttingDown(),
    now: deps.now
  })
}
