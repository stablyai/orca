// The stream bubble that answers one WeCom callback: opened at once, replaced as the agent works, ended once.
import { randomUUID } from 'node:crypto'
import {
  WECOM_LIMITS,
  WECOM_TEXT,
  utf8Bytes,
  type WeComFrame,
  type WeComNumberLimits
} from '#shared/connector-bot-wecom-contract'
import { wecomReplyText } from './wecom-reply-copy'
import { wecomAnswerFrame, wecomThinkFrame, wecomThinkText } from './wecom-think'

export type WeComAck = WeComFrame & { errcode: number }

type StreamLimits = Pick<
  WeComNumberLimits,
  'streamStopMs' | 'streamContentMaxBytes' | 'streamUpdateMinMs'
>

type Slot = {
  streamId: string
  lastSentAt: number
  shown: string
  pending: string | null
  /** Fires the next throttled update. */
  throttle: ReturnType<typeof setTimeout> | null
  /** A frame is awaiting its acknowledgement, so progress must coalesce until it lands. */
  inFlight: boolean
  /** Ends the stream before WeCom's 6-minute limit. */
  expiry: ReturnType<typeof setTimeout>
  /** Ended for good: finished, expired, or refused. Later text goes out as a new message. */
  closed: boolean
  /** The folded process shown before the answer, redacted and clipped. */
  think: string
}

export type WeComStreamReplyOptions = {
  reply: (reqId: string, body: unknown) => Promise<WeComAck>
  now?: () => number
  limits?: Partial<StreamLimits>
  /** The stream reached its time limit; what comes later is a new message. */
  onExpired?: (reqId: string) => void
}

/** The newest `maxBytes` of `text`, never cut inside a character. */
export function wecomStreamClip(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) {
    return text
  }
  const chars = [...text]
  let kept = 0
  let start = chars.length
  while (start > 0) {
    const size = utf8Bytes(chars[start - 1]!)
    if (kept + size > maxBytes) {
      break
    }
    kept += size
    start -= 1
  }
  return chars.slice(start).join('')
}

/**
 * One bubble per callback, replied under its `req_id`. WeCom replaces the whole content with each
 * frame, so every frame carries the whole text so far.
 */
export class WeComStreamReply {
  private readonly now: () => number
  private readonly limits: StreamLimits
  private readonly slots = new Map<string, Slot>()

  constructor(private readonly opts: WeComStreamReplyOptions) {
    this.now = opts.now ?? Date.now
    this.limits = { ...WECOM_LIMITS, ...opts.limits }
  }

  /** WeCom closes a callback with no reply in 5 seconds, so this is the first thing a message does. */
  async open(reqId: string, text: string = WECOM_TEXT.holding): Promise<void> {
    this.abandon(reqId)
    const slot: Slot = {
      streamId: randomUUID(),
      lastSentAt: 0,
      shown: '',
      pending: null,
      throttle: null,
      inFlight: false,
      expiry: setTimeout(() => this.expire(reqId), this.limits.streamStopMs),
      closed: false,
      think: ''
    }
    slot.expiry.unref?.()
    this.slots.set(reqId, slot)
    try {
      await this.push(reqId, slot, text, false)
    } catch (error) {
      this.abandon(reqId)
      throw error
    }
  }

  isOpen(reqId: string): boolean {
    const slot = this.slots.get(reqId)
    return slot !== undefined && !slot.closed
  }

  /** Shows the turn's redacted progress inside the one folded thinking block. */
  setThink(reqId: string, think: string): boolean {
    const slot = this.slots.get(reqId)
    if (!slot || slot.closed) {
      return false
    }
    slot.think = wecomThinkText(think)
    return this.update(reqId, wecomThinkFrame(slot.think))
  }

  /** Replaces the bubble with `text` soon; false when the stream already ended. */
  update(reqId: string, text: string): boolean {
    const slot = this.slots.get(reqId)
    if (!slot || slot.closed) {
      return false
    }
    slot.pending = text
    this.scheduleUpdate(reqId, slot)
    return true
  }

  /** Ends the stream, showing `text` in place of what it showed; false when it had already ended. */
  async finish(reqId: string, text?: string): Promise<boolean> {
    const slot = this.slots.get(reqId)
    if (!slot || slot.closed) {
      return false
    }
    this.abandon(reqId)
    const answer = text ?? slot.pending ?? slot.shown
    await this.push(
      reqId,
      slot,
      wecomAnswerFrame(slot.think, answer, this.limits.streamContentMaxBytes),
      true
    )
    return true
  }

  /** Forgets every open stream, as when the socket is going away. */
  closeAll(): void {
    for (const reqId of this.slots.keys()) {
      this.abandon(reqId)
    }
  }

  private abandon(reqId: string): void {
    const slot = this.slots.get(reqId)
    if (!slot) {
      return
    }
    slot.closed = true
    clearTimeout(slot.throttle ?? undefined)
    clearTimeout(slot.expiry)
    this.slots.delete(reqId)
  }

  /** At the time limit the bubble says so; what the agent writes later is a new message. */
  private expire(reqId: string): void {
    const slot = this.slots.get(reqId)
    if (!slot || slot.closed) {
      return
    }
    this.abandon(reqId)
    void this.push(
      reqId,
      slot,
      wecomAnswerFrame(slot.think, wecomReplyText('closing'), this.limits.streamContentMaxBytes),
      true
    ).catch(() => undefined)
    this.opts.onExpired?.(reqId)
  }

  /** Only the newest progress waits behind an in-flight frame. */
  private scheduleUpdate(reqId: string, slot: Slot): void {
    if (slot.closed || slot.inFlight || slot.throttle || slot.pending === null) {
      return
    }
    const wait = this.limits.streamUpdateMinMs - (this.now() - slot.lastSentAt)
    const send = (): void => {
      slot.throttle = null
      if (slot.closed || slot.inFlight || slot.pending === null) {
        return
      }
      void this.push(reqId, slot, slot.pending, false).catch(() => undefined)
    }
    if (wait <= 0) {
      send()
    } else {
      slot.throttle = setTimeout(send, wait)
      slot.throttle.unref?.()
    }
  }

  private async push(reqId: string, slot: Slot, text: string, finish: boolean): Promise<void> {
    const content = wecomStreamClip(text, this.limits.streamContentMaxBytes)
    const consumed = slot.pending
    slot.inFlight = true
    try {
      const ack = await this.opts.reply(reqId, {
        msgtype: 'stream',
        stream: { id: slot.streamId, content, finish }
      })
      if (ack.errcode !== 0) {
        // Refused (the callback is old, or the limit passed): the text goes out as a new message.
        this.abandon(reqId)
        throw new Error(`wecom_stream_refused_${ack.errcode}`)
      }
      slot.shown = content
      // A newer update arrived while this frame waited; keep it for the next one.
      if (slot.pending === consumed) {
        slot.pending = null
      }
      slot.lastSentAt = this.now()
    } catch (error) {
      if (!slot.closed) {
        // A transport failure leaves no usable stream; later text takes the proactive path.
        this.abandon(reqId)
      }
      throw error
    } finally {
      slot.inFlight = false
    }
    this.scheduleUpdate(reqId, slot)
  }
}
