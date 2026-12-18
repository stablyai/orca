// The calls `orca bot call` has rung and not yet heard back on, and when each bot last rang.
import {
  BOT_CALL_MIN_INTERVAL_MS,
  BOT_CALL_RING_MS,
  type BotCallOutcome
} from '../../shared/bots/bot-voice-call'

// A window answers missed itself at BOT_CALL_RING_MS; this covers a host with no window to answer.
const UNANSWERED_GRACE_MS = 5_000

type RingingCall = {
  botId: string
  sessionId: string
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

  /** Settles with the owner's answer, or missed when no one answers in time. */
  ring(call: { callId: string; botId: string; sessionId: string }): Promise<BotCallOutcome> {
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.answer(call.callId, 'missed'),
        BOT_CALL_RING_MS + UNANSWERED_GRACE_MS
      )
      this.ringing.set(call.callId, {
        botId: call.botId,
        sessionId: call.sessionId,
        settle: (outcome) => {
          clearTimeout(timer)
          resolve(outcome)
        }
      })
    })
  }

  /** The call answered, or null when it was already answered or never rang. */
  answer(callId: string, outcome: BotCallOutcome): { botId: string; sessionId: string } | null {
    const call = this.ringing.get(callId)
    if (!call) {
      return null
    }
    this.ringing.delete(callId)
    call.settle(outcome)
    return { botId: call.botId, sessionId: call.sessionId }
  }
}

export const botCallRinger = new BotCallRinger()
