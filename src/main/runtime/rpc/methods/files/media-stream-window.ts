import { MEDIA_FILE_STREAM_FRAME_BYTES } from '../../../../../shared/file-content/media-file-stream'

export const MEDIA_STREAM_MIN_WINDOW_BYTES = 2 * MEDIA_FILE_STREAM_FRAME_BYTES
// Bytes queued beyond the round trip delay terminals sharing the link by up to this long.
const QUEUE_ALLOWANCE_MS = 100

type SentFrame = { end: number; at: number; ackedThen: number; ackedAtThen: number }

/** How far a stream may run ahead of its acks: what the link delivers in a round trip plus a short queue. */
export class MediaStreamWindow {
  private readonly inFlight: SentFrame[] = []
  private acked = 0
  private ackedAt: number
  private minRoundTripMs = Infinity
  private bytesPerMs = 0
  private window = MEDIA_STREAM_MIN_WINDOW_BYTES

  constructor(
    private readonly maxBytes: number,
    now: number
  ) {
    this.ackedAt = now
  }

  get ackedBytes(): number {
    return this.acked
  }

  hasRoom(sent: number, next: number): boolean {
    return sent + next - this.acked <= this.window
  }

  sent(end: number, now: number): void {
    if (this.inFlight.length === 0) {
      // An idle spell is not time the link spent delivering.
      this.ackedAt = now
    }
    this.inFlight.push({ end, at: now, ackedThen: this.acked, ackedAtThen: this.ackedAt })
  }

  ack(acked: number, now: number): void {
    if (acked <= this.acked) {
      return
    }
    let newest: SentFrame | undefined
    while (this.inFlight.length > 0 && this.inFlight[0]!.end <= acked) {
      newest = this.inFlight.shift()
    }
    this.acked = acked
    this.ackedAt = now
    if (!newest) {
      return
    }
    this.minRoundTripMs = Math.min(this.minRoundTripMs, Math.max(1, now - newest.at))
    const rate = (acked - newest.ackedThen) / Math.max(1, now - newest.ackedAtThen)
    this.bytesPerMs = Math.max(rate, this.bytesPerMs * 0.9)
    const target = this.bytesPerMs * (this.minRoundTripMs + QUEUE_ALLOWANCE_MS)
    // Whole frames, rounded up, or a long round trip would never earn its next one.
    const frames = Math.ceil(target / MEDIA_FILE_STREAM_FRAME_BYTES)
    this.window = Math.min(
      this.maxBytes,
      Math.max(MEDIA_STREAM_MIN_WINDOW_BYTES, frames * MEDIA_FILE_STREAM_FRAME_BYTES)
    )
  }
}
