import type { DaemonEvent } from '../protocol/daemon-stream-events'
import { trackDaemonBusyReply } from '../../bun-runtime/bun-aot-helper-session-health'
import { helperForDaemon } from './daemon-runtime-health'

const BURST_CHARS = 256 * 1024
const BURST_MS = 250
const PING_GAP_MS = 10_000
const PING_TIMEOUT_MS = 5_000
const SAMPLES_PER_DAEMON = 5

type DaemonClient = {
  onEvent(listener: (event: unknown) => void): () => void
  getDaemonIdentity(): { launchNonce: string } | null
  request<T>(type: 'ping', payload: undefined, timeoutMs: number): Promise<T>
}

/** A chat relay can keep the client alive after its terminals move. */
export function meterDaemonBusyReply(client: DaemonClient): () => void {
  const meter = new DaemonBusyReplyMeter(client)
  return client.onEvent((raw) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client parsed it as a daemon event.
    const event = raw as DaemonEvent
    if (event.type === 'event' && event.event === 'data') {
      meter.noteOutput(event.payload.data.length)
    }
  })
}

/** Times how long the daemon takes to answer while output floods, which is what Ctrl+C and typing wait for. */
class DaemonBusyReplyMeter {
  private chars = 0
  private burstStartedAt = 0
  private nextPingAt = 0
  private nonce: string | null = null
  private samples: number[] = []

  constructor(private readonly client: DaemonClient) {}

  /** Runs for every output event, so it only counts until a burst is large enough. */
  noteOutput(chars: number): void {
    this.chars += chars
    if (this.chars < BURST_CHARS) {
      return
    }
    const now = performance.now()
    const isBurst = now - this.burstStartedAt <= BURST_MS
    this.chars = 0
    this.burstStartedAt = now
    if (isBurst && now >= this.nextPingAt) {
      this.nextPingAt = now + PING_GAP_MS
      void this.ping(now).catch(() => {})
    }
  }

  private async ping(startedAt: number): Promise<void> {
    const nonce = this.client.getDaemonIdentity()?.launchNonce
    const helper = nonce ? helperForDaemon(nonce) : undefined
    if (!nonce || !helper) {
      return
    }
    if (nonce !== this.nonce) {
      this.nonce = nonce
      this.samples = []
    }
    if (this.samples.length >= SAMPLES_PER_DAEMON) {
      return
    }
    await this.client.request('ping', undefined, PING_TIMEOUT_MS).catch((error: unknown) => {
      // A daemon too busy to answer is the slowest sample; a lost one is none.
      if (performance.now() - startedAt < PING_TIMEOUT_MS) {
        throw error
      }
    })
    if (this.nonce !== nonce) {
      return
    }
    this.samples.push(performance.now() - startedAt)
    if (this.samples.length === SAMPLES_PER_DAEMON) {
      const sorted = [...this.samples].sort((a, b) => a - b)
      trackDaemonBusyReply(helper, sorted[2] ?? 0, sorted[4] ?? 0)
    }
  }
}
