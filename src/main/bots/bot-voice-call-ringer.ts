// The calls `orca bot call` has rung and not yet heard back on, and when each bot last rang.
import {
  BOT_CALL_MIN_INTERVAL_MS,
  BOT_CALL_RING_MS,
  type BotCallOutcome
} from '../../shared/bots/bot-voice-call'

export type RungCall = { botId: string; sessionId: string; message?: string }

export type RingingCall = RungCall & {
  /** Wall-clock deadline (epoch ms) at which the ring expires. */
  deadline?: number
  settle: (outcome: BotCallOutcome) => void
}

export class BotCallRinger {
  private readonly lastRingAt = new Map<string, number>()
  private readonly ringing = new Map<string, RingingCall>()

  /** Takes the bot's next ring, or false while its last one is under BOT_CALL_MIN_INTERVAL_MS old. */
  reserve(botId: string, now: number): boolean {
    const last = this.lastRingAt.get(botId)
    if (last !== undefined && now - last < BOT_CALL_MIN_INTERVAL_MS) {
      return false
    }
    this.lastRingAt.set(botId, now)
    return true
  }

  /** Settles with the owner's answer, or missed when no one answers within BOT_CALL_RING_MS. The
   *  host keeps the deadline itself: a window may be gone, or answer late. */
  ring(call: RungCall & { callId: string }): Promise<BotCallOutcome> {
    const { callId, ...rung } = call
    const deadline = Date.now() + BOT_CALL_RING_MS
    return new Promise((resolve) => {
      let settled = false
      const timer = setTimeout(() => this.answer(callId, 'missed'), BOT_CALL_RING_MS)
      this.ringing.set(callId, {
        ...rung,
        deadline,
        settle: (outcome) => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          resolve(outcome)
        }
      })
    })
  }

  /** Takes a call off the ring, to settle once its outcome is known (an accepted call may still
   *  fail to start). Null when it was already answered or never rang. */
  take(callId: string): RingingCall | null {
    const call = this.ringing.get(callId)
    if (!call) {
      return null
    }
    this.ringing.delete(callId)
    return call
  }

  /** The call answered, or null when it was already answered or never rang. */
  answer(callId: string, outcome: BotCallOutcome): RungCall | null {
    const call = this.take(callId)
    if (!call) {
      return null
    }
    const { settle, deadline: _deadline, ...rung } = call
    settle(outcome)
    return rung
  }
}

export const botCallRinger = new BotCallRinger()
