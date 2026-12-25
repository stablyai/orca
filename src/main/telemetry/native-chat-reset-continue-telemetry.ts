// Closed-enum, non-throwing telemetry for native chat usage-limit reset continuation.
// Never include names, ids, paths, prompts or error text.

import * as agents from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import type * as schema from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { track } from './client'

export const RESET_CONTINUE_HELD_MS = 10 * 60_000
export type ResetContinueGate = 'sent' | 'ended' | schema.ResetContinueHeldReason
type Gate = ResetContinueGate | (() => ResetContinueGate)

export const bucketResetContinueMs = (ms: number): schema.ResetContinueBucket =>
  !Number.isFinite(ms) || ms < 60_000
    ? '<1m'
    : ms < 180_000
      ? '1-3m'
      : ms < RESET_CONTINUE_HELD_MS
        ? '3-10m'
        : '>10m'

const safe = (fn: () => void): void => {
  try {
    fn()
  } catch {}
}
const emit = (p: Parameters<typeof track<'native_chat_reset_continue'>>[1]): void =>
  safe(() => track('native_chat_reset_continue', p))

type Rec = { provider: string; location: { executionHostId: string; workspaceId: string } }
type LogFields = { scope: string; sessionId: string; [k: string]: unknown }
type Host = {
  store: { hostId: string; getRecord: (id: string) => Rec | null }
  isBotHome?: (workspaceId: string) => boolean
  logger?: { warn: (msg: string, fields: LogFields) => void }
}
type Cut = { turnEndedAt?: number; chain?: number }
type Read = Cut & { turnItemId: string; resetsAt?: number; signedOut?: unknown; switchOnly?: true }
type Early = { turn: string; at: number; provider: Entry['provider']; named: boolean }
const emitEarly = (p: Early, result: 'sent' | 'refused') =>
  track('native_chat_early_continue', { provider: p.provider, named: p.named, result })
type Entry = {
  turnItemId: string
  resetsAt: number
  dueAt?: number
  goneAt?: number
  provider: agents.NativeChatAgent | 'other'
  bot: boolean
  held: boolean
  gate?: schema.ResetContinueHeldReason
}

const validAt = (r: Read | null) =>
  r && !r.signedOut && !r.switchOnly && Number.isFinite(r.resetsAt ?? Number.NaN)
    ? r.resetsAt
    : undefined

/** In-memory tracker emitting once per (chat, limit), plus one "sent" if held sends later. */
export class NativeChatResetContinueTracker {
  private disposed = false
  private readonly active = new Map<string, Entry>()
  private readonly early = new Map<string, Early>()
  constructor(
    private readonly now: () => number,
    private readonly host: Host
  ) {}

  private each(scoped: ReadonlySet<string> | undefined, fn: (e: Entry, id: string) => void): void {
    for (const id of scoped ?? this.active.keys()) {
      const e = this.active.get(id)
      if (e) {
        fn(e, id)
      }
    }
  }
  beginPass = (scoped?: ReadonlySet<string>): void =>
    safe(() => this.each(scoped, (e) => (e.gate = undefined)))
  retain = (shown: ReadonlySet<string>): void =>
    safe(() => {
      this.active.forEach((e, id) => !shown.has(id) && this.settle(id, e, 'ended', this.now()))
      this.early.forEach((_, id) => !shown.has(id) && this.early.delete(id))
    })
  clear = (): void =>
    safe(() => {
      this.disposed = true
      this.active.clear()
      this.early.clear()
    })

  observe = (id: string, read: Read | null, register = false): void =>
    safe(() => {
      const now = this.now()
      const p = this.early.get(id)
      if (p && read && read.turnItemId !== p.turn) {
        this.early.delete(id)
        const refused = !read.signedOut && !read.switchOnly && (read.chain ?? 0) > 0
        if (refused && (read.turnEndedAt ?? now) - p.at <= RESET_CONTINUE_HELD_MS) {
          emitEarly(p, 'refused')
        }
      }
      const e = this.active.get(id)
      const at = validAt(read)
      if (!e) {
        if (this.disposed || !register || !read || at === undefined || !(at > now)) {
          return
        }
        const { store, isBotHome } = this.host
        const rec = store.getRecord(id)
        if (rec?.location.executionHostId === store.hostId) {
          this.active.set(id, {
            turnItemId: read.turnItemId,
            resetsAt: at,
            provider: agents.isNativeChatAgent(rec.provider) ? rec.provider : 'other',
            bot: isBotHome?.(rec.location.workspaceId) === true || isBotGroupMemberSession(id),
            held: false
          })
        }
      } else if (!read) {
        e.dueAt ??= e.goneAt === undefined && now >= e.resetsAt ? now : undefined
        e.goneAt ??= now
      } else if (e.turnItemId !== read.turnItemId || e.resetsAt !== at) {
        this.settle(id, e, 'ended', now)
      } else {
        e.goneAt = undefined
        e.dueAt ??= now >= e.resetsAt ? now : undefined
      }
    })

  report = (id: string, gate: Gate, early?: () => 'named' | 'unnamed' | undefined): void =>
    safe(() => {
      const e = this.active.get(id)
      const g = e ? (typeof gate === 'function' ? gate() : gate) : undefined
      if (g === 'sent' || g === 'ended') {
        const now = this.now()
        this.settle(id, e!, g, now)
        const kind = g === 'sent' && now < e!.resetsAt ? early?.() : undefined
        if (kind) {
          const p = { turn: e!.turnItemId, at: now, provider: e!.provider, named: kind === 'named' }
          if (this.early.size >= 256) {
            this.early.delete(this.early.keys().next().value!)
          }
          this.early.set(id, p)
          emitEarly(p, 'sent')
        }
      } else if (e && g && !e.held) {
        e.gate = g
      }
    })

  private settle(id: string, e: Entry, outcome: 'sent' | 'ended', now: number): void {
    this.active.delete(id)
    if (now < e.resetsAt || (e.goneAt !== undefined && e.dueAt === undefined)) {
      return
    }
    const base = { provider: e.provider, bot: e.bot }
    if (outcome === 'sent') {
      return emit({
        ...base,
        result: 'sent',
        bucket: bucketResetContinueMs(now - (e.dueAt ?? now))
      })
    }
    const rec = this.host.store.getRecord(id)
    if (!e.held && (!rec || rec.location.executionHostId === this.host.store.hostId)) {
      emit({ ...base, result: 'ended' })
    }
  }

  finishPass = (scoped?: ReadonlySet<string>): void =>
    safe(() => {
      const now = this.now()
      if (!scoped) {
        this.early.forEach((p, id) => now > p.at + RESET_CONTINUE_HELD_MS && this.early.delete(id))
      }
      this.each(scoped, (e, id) => {
        if (e.goneAt !== undefined) {
          if (now >= e.goneAt + RESET_CONTINUE_HELD_MS) {
            this.settle(id, e, 'ended', now)
          }
          return
        }
        if (!e.gate || e.held || e.dueAt === undefined || now < e.dueAt + RESET_CONTINUE_HELD_MS) {
          return
        }
        e.held = true
        const p = { provider: e.provider, bot: e.bot, reason: e.gate }
        emit({ ...p, result: 'held' })
        const log = { scope: 'usage-limit-continue', sessionId: id, ...p }
        safe(() => this.host.logger?.warn('reset continue held', log))
      })
    })
}
