// Closed-enum, non-throwing telemetry for native chat usage-limit reset continuation.
// Never include names, ids, paths, prompts or error text.

import {
  isNativeChatAgent,
  type NativeChatAgent
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type {
  ResetContinueBucket,
  ResetContinueHeldReason
} from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { track } from './client'

const ONE_MINUTE_MS = 60_000
const THREE_MINUTES_MS = 180_000
const TEN_MINUTES_MS = 10 * 60_000

export type ResetContinueGate = 'sent' | 'ended' | ResetContinueHeldReason
type GateOrReader = ResetContinueGate | (() => ResetContinueGate)

function bucketResetContinueMs(ms: number): ResetContinueBucket {
  if (!Number.isFinite(ms) || ms < ONE_MINUTE_MS) {
    return '<1m'
  }
  if (ms < THREE_MINUTES_MS) {
    return '1-3m'
  }
  return ms < TEN_MINUTES_MS ? '3-10m' : '>10m'
}

function neverThrow(run: () => void): void {
  try {
    run()
  } catch {}
}

type SessionRecord = {
  provider: string
  location: { executionHostId: string; workspaceId: string }
}
type LogFields = { scope: string; sessionId: string; [field: string]: unknown }
type Host = {
  store: { hostId: string; getRecord: (id: string) => SessionRecord | null }
  isBotHome?: (workspaceId: string) => boolean
  logger?: { warn: (message: string, fields: LogFields) => void }
}

/** The usage-limit stop a chat's journal shows now. */
type ObservedCut = {
  turnItemId: string
  turnEndedAt?: number
  /** Automatic continues already spent before this stop. */
  chain?: number
  retryUnsent?: true
  resetsAt?: number
  signedOut?: unknown
  switchOnly?: true
}

/** A chat waiting for its limit to reset. */
type WaitingChat = {
  turnItemId: string
  resetsAt: number
  retryUnsent?: true
  /** When the reset was first seen to have passed. */
  dueSince?: number
  /** When the chat was first seen without its stop. */
  missingSince?: number
  provider: NativeChatAgent | 'other'
  bot: boolean
  heldReported: boolean
  /** What held the continue back in this pass. */
  heldReason?: ResetContinueHeldReason
}

/** A continue sent before the limit's reset. */
type EarlyContinue = {
  turnItemId: string
  sentAt: number
  provider: WaitingChat['provider']
  /** Whether the stop said which limit had run out. */
  named: boolean
}

function emitResetContinue(event: Parameters<typeof track<'native_chat_reset_continue'>>[1]): void {
  neverThrow(() => track('native_chat_reset_continue', event))
}

function emitEarlyContinue(early: EarlyContinue, result: 'sent' | 'refused'): void {
  neverThrow(() =>
    track('native_chat_early_continue', { provider: early.provider, named: early.named, result })
  )
}

function readResetTime(cut: ObservedCut | null): number | undefined {
  if (!cut || cut.signedOut || cut.switchOnly) {
    return undefined
  }
  return Number.isFinite(cut.resetsAt) ? cut.resetsAt : undefined
}

/** In-memory tracker emitting once per (chat, limit), plus one "sent" if held sends later. */
export class NativeChatResetContinueTracker {
  private disposed = false
  private readonly waitingChats = new Map<string, WaitingChat>()
  private readonly earlyContinues = new Map<string, EarlyContinue>()
  constructor(
    private readonly now: () => number,
    private readonly host: Host
  ) {}

  private forEachWaiting(
    scoped: ReadonlySet<string> | undefined,
    visit: (chat: WaitingChat, id: string) => void
  ): void {
    for (const id of scoped ?? this.waitingChats.keys()) {
      const chat = this.waitingChats.get(id)
      if (chat) {
        visit(chat, id)
      }
    }
  }

  beginPass = (scoped?: ReadonlySet<string>): void =>
    neverThrow(() =>
      this.forEachWaiting(scoped, (chat) => {
        chat.heldReason = undefined
      })
    )

  retain = (shown: ReadonlySet<string>): void =>
    neverThrow(() => {
      this.waitingChats.forEach((chat, id) => {
        if (!shown.has(id)) {
          this.settle(id, chat, 'ended', this.now())
        }
      })
      this.earlyContinues.forEach((_early, id) => {
        if (!shown.has(id)) {
          this.earlyContinues.delete(id)
        }
      })
    })

  clear = (): void =>
    neverThrow(() => {
      this.disposed = true
      this.waitingChats.clear()
      this.earlyContinues.clear()
    })

  observe = (id: string, cut: ObservedCut | null, register = false): void =>
    neverThrow(() => {
      const now = this.now()
      this.settleEarlyContinue(id, cut, now)
      const chat = this.waitingChats.get(id)
      const resetsAt = readResetTime(cut)
      if (!chat) {
        if (register && cut && resetsAt !== undefined && resetsAt > now) {
          this.startWaiting(id, cut.turnItemId, resetsAt, cut.retryUnsent)
        }
        return
      }
      if (!cut) {
        if (chat.missingSince === undefined && now >= chat.resetsAt) {
          chat.dueSince ??= now
        }
        chat.missingSince ??= now
        return
      }
      if (chat.turnItemId !== cut.turnItemId || chat.resetsAt !== resetsAt) {
        this.settle(id, chat, 'ended', now)
        return
      }
      chat.missingSince = undefined
      if (cut.retryUnsent) {
        chat.retryUnsent = true
      }
      if (now >= chat.resetsAt) {
        chat.dueSince ??= now
      }
    })

  /** A new stop soon after an early continue means the provider refused it. */
  private settleEarlyContinue(id: string, cut: ObservedCut | null, now: number): void {
    const early = this.earlyContinues.get(id)
    if (!early || !cut || cut.turnItemId === early.turnItemId) {
      return
    }
    this.earlyContinues.delete(id)
    const isRefusal = !cut.signedOut && !cut.switchOnly && (cut.chain ?? 0) > 0
    if (isRefusal && (cut.turnEndedAt ?? now) - early.sentAt <= TEN_MINUTES_MS) {
      emitEarlyContinue(early, 'refused')
    }
  }

  private startWaiting(id: string, turnItemId: string, resetsAt: number, retryUnsent?: true): void {
    if (this.disposed) {
      return
    }
    const { store, isBotHome } = this.host
    const record = store.getRecord(id)
    if (record?.location.executionHostId !== store.hostId) {
      return
    }
    this.waitingChats.set(id, {
      turnItemId,
      resetsAt,
      ...(retryUnsent ? { retryUnsent: true } : {}),
      provider: isNativeChatAgent(record.provider) ? record.provider : 'other',
      bot: isBotHome?.(record.location.workspaceId) === true || isBotGroupMemberSession(id),
      heldReported: false
    })
  }

  report = (id: string, gateOrReader: GateOrReader, kind?: 'named' | 'unnamed'): void =>
    neverThrow(() => {
      const chat = this.waitingChats.get(id)
      const priorEarly = this.earlyContinues.get(id)
      if (gateOrReader === 'sent') {
        this.earlyContinues.delete(id)
      }
      if (!chat) {
        return
      }
      const gate = typeof gateOrReader === 'function' ? gateOrReader() : gateOrReader
      if (gate === 'sent') {
        this.earlyContinues.delete(id)
      }
      if (gate !== 'sent' && gate !== 'ended') {
        if (gate && !chat.heldReported) {
          chat.heldReason = gate
        }
        return
      }
      const now = this.now()
      this.settle(id, chat, gate, now)
      if (gate === 'sent' && kind && now < chat.resetsAt) {
        const sameTry = priorEarly?.turnItemId === chat.turnItemId || chat.retryUnsent === true
        const early = {
          turnItemId: chat.turnItemId,
          sentAt: now,
          provider: chat.provider,
          named: kind === 'named'
        }
        this.earlyContinues.set(id, early)
        if (!sameTry) {
          emitEarlyContinue(early, 'sent')
        }
      }
    })

  private settle(id: string, chat: WaitingChat, outcome: 'sent' | 'ended', now: number): void {
    this.waitingChats.delete(id)
    const wentMissingBeforeDue = chat.missingSince !== undefined && chat.dueSince === undefined
    if (now < chat.resetsAt || wentMissingBeforeDue) {
      return
    }
    const { provider, bot } = chat
    if (outcome === 'sent') {
      const bucket = bucketResetContinueMs(now - (chat.dueSince ?? now))
      emitResetContinue({ provider, bot, result: 'sent', bucket })
      return
    }
    const { store } = this.host
    const record = store.getRecord(id)
    if (!chat.heldReported && (!record || record.location.executionHostId === store.hostId)) {
      emitResetContinue({ provider, bot, result: 'ended' })
    }
  }

  finishPass = (scoped?: ReadonlySet<string>): void =>
    neverThrow(() => {
      const now = this.now()
      this.forEachWaiting(scoped, (chat, id) => {
        if (chat.missingSince !== undefined) {
          if (now >= chat.missingSince + TEN_MINUTES_MS) {
            this.settle(id, chat, 'ended', now)
          }
          return
        }
        const { provider, bot, heldReason, dueSince } = chat
        if (!heldReason || chat.heldReported || dueSince === undefined) {
          return
        }
        if (now < dueSince + TEN_MINUTES_MS) {
          return
        }
        chat.heldReported = true
        emitResetContinue({ provider, bot, reason: heldReason, result: 'held' })
        neverThrow(() =>
          this.host.logger?.warn('reset continue held', {
            scope: 'usage-limit-continue',
            sessionId: id,
            provider,
            bot,
            reason: heldReason
          })
        )
      })
    })
}
