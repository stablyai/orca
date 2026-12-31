// Frames a viewer may have in flight before it acks one. Three cover 2-frame coalesced acks and decode on fast 60 fps links.
const BASE_WINDOW_FRAMES = 3
// Keep room for a coalesced pair of acks even on a saturated link.
const MIN_WINDOW_FRAMES = 2
// 16 keeps 10 fps up to a 1.6 s round trip.
const MAX_WINDOW_FRAMES = 16
// Allow for the phone's two-frame ACK timer and scheduling jitter.
const ACK_COALESCE_MS = 45
const QUEUE_DELAY_ALLOWANCE_MS = ACK_COALESCE_MS + 25
// The shell drops oversize frames unannounced; probe with one frame, backing off, when acks stop.
const STALL_PROBE_MS = 2_000
const STALL_PROBE_MAX_MS = 8_000

export type BrowserScreencastFrameCredit = {
  canSend: () => boolean
  /** Filling a new viewer's window can be ordinary propagation delay on a fast link. */
  isCongested?: () => boolean
  recordSent: (seq: number) => void
  /** Cumulative: credits every sent frame up to and including `seq`. */
  acknowledge: (seq: number) => void
  dispose: () => void
}

type SentFrame = { seq: number; sentAt: number }

/** Bounds a viewer's unacked frames by queueing delay rather than a fixed count, so a long but
 * idle link keeps its frame rate while a slow one stops filling buffers between host and phone. */
export function createBrowserScreencastFrameCredit(options: {
  /** Credit opened up: send the newest held frame, if any. */
  onCreditAvailable: () => void
}): BrowserScreencastFrameCredit {
  const inFlight: SentFrame[] = []
  let windowFrames = BASE_WINDOW_FRAMES
  // Lowest send-to-ack time seen; never raised, so queueing delay cannot inflate the window.
  let minRttMs: number | null = null
  let blockedThroughSeq = -1
  let delayedAck = false
  let probeDelayMs = STALL_PROBE_MS
  let probeTimer: ReturnType<typeof setTimeout> | null = null
  let probeReady = false

  const clearProbe = (): void => {
    if (probeTimer) {
      clearTimeout(probeTimer)
      probeTimer = null
    }
  }

  const armProbe = (): void => {
    if (probeTimer) {
      return
    }
    probeTimer = setTimeout(() => {
      probeTimer = null
      probeReady = true
      probeDelayMs = Math.min(probeDelayMs * 2, STALL_PROBE_MAX_MS)
      options.onCreditAvailable()
    }, probeDelayMs)
  }

  const overdue = (): boolean =>
    minRttMs !== null &&
    inFlight.length > 0 &&
    Date.now() - inFlight[0]!.sentAt >= minRttMs + QUEUE_DELAY_ALLOWANCE_MS

  const hasCredit = (): boolean => {
    if (probeReady || inFlight.length < MIN_WINDOW_FRAMES) {
      return true
    }
    if (inFlight.length >= windowFrames) {
      return false
    }
    return !overdue()
  }

  return {
    isCongested: () => delayedAck || (overdue() && inFlight[0]!.seq <= blockedThroughSeq),
    canSend() {
      if (hasCredit()) {
        return true
      }
      blockedThroughSeq = inFlight.at(-1)!.seq
      armProbe()
      return false
    },
    recordSent(seq) {
      probeReady = false
      inFlight.push({ seq, sentAt: Date.now() })
      // A probe past the cap means older frames are presumed lost.
      if (inFlight.length > MAX_WINDOW_FRAMES) {
        inFlight.shift()
      }
    },
    acknowledge(seq) {
      // inFlight is in seq order, so the acked frames are a prefix.
      let count = 0
      while (count < inFlight.length && inFlight[count]!.seq <= seq) {
        count += 1
      }
      if (count === 0) {
        return
      }
      const newest = inFlight[count - 1]!
      if (newest.seq === seq) {
        const rtt = Date.now() - newest.sentAt
        const firstAck = minRttMs === null
        minRttMs = minRttMs === null ? rtt : Math.min(minRttMs, rtt)
        // If a closely spaced pair comes back singly, it already stretched out on the link.
        const next = inFlight[count]
        const unpaired = count === 1 && next && next.sentAt - newest.sentAt < ACK_COALESCE_MS
        const allowance = unpaired ? ACK_COALESCE_MS - 10 : QUEUE_DELAY_ALLOWANCE_MS
        delayedAck = seq <= blockedThroughSeq && rtt > minRttMs + allowance
        if (delayedAck) {
          windowFrames = Math.max(MIN_WINDOW_FRAMES, windowFrames - 1)
        } else if (!firstAck && inFlight.length >= windowFrames) {
          windowFrames = Math.min(MAX_WINDOW_FRAMES, windowFrames + count)
        } else if (inFlight.length === count) {
          windowFrames = Math.max(BASE_WINDOW_FRAMES, windowFrames)
        }
      }
      inFlight.splice(0, count)
      clearProbe()
      probeDelayMs = STALL_PROBE_MS
      options.onCreditAvailable()
    },
    dispose: clearProbe
  }
}

type CreditedSubscription = {
  pairedDeviceId: string | undefined
  credit: BrowserScreencastFrameCredit
}

// Keyed by subscription id: the relay keeps it intact, and it is unguessable per viewer.
const creditedSubscriptions = new Map<string, CreditedSubscription>()

export function registerBrowserScreencastFrameCredit(
  subscriptionId: string,
  pairedDeviceId: string | undefined,
  credit: BrowserScreencastFrameCredit
): () => void {
  const entry = { pairedDeviceId, credit }
  creditedSubscriptions.set(subscriptionId, entry)
  return () => {
    if (creditedSubscriptions.get(subscriptionId) === entry) {
      creditedSubscriptions.delete(subscriptionId)
    }
    credit.dispose()
  }
}

/** False when the subscription ended or belongs to another device; late acks are normal. */
export function acknowledgeBrowserScreencastFrame(
  subscriptionId: string,
  pairedDeviceId: string | undefined,
  seq: number
): boolean {
  const entry = creditedSubscriptions.get(subscriptionId)
  if (!entry || entry.pairedDeviceId !== pairedDeviceId) {
    return false
  }
  entry.credit.acknowledge(seq)
  return true
}
