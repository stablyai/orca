import {
  SNAPSHOT_SERIALIZER_FIDELITY_DAEMON_PROTOCOL_VERSION,
  supportsMode2031UnsubscribeFact
} from '../../protocol/daemon-protocol-version'
import type { DaemonClient } from '../../transport/client/daemon-client'

/** Tells the daemon which sessions to hold back: paused for backpressure, thinned while hidden. */
export class DaemonPtyProducers {
  private readonly paused = new Set<string>()
  private readonly backgrounded = new Set<string>()
  private readonly resumesOwedOnReconnect = new Set<string>()

  constructor(private readonly client: Pick<DaemonClient, 'protocolVersion' | 'notify'>) {}

  private get supportsFlowControl(): boolean {
    return this.client.protocolVersion >= 19
  }

  get canDelegateBackground(): boolean {
    return (
      this.client.protocolVersion >= SNAPSHOT_SERIALIZER_FIDELITY_DAEMON_PROTOCOL_VERSION &&
      supportsMode2031UnsubscribeFact(this.client.protocolVersion)
    )
  }

  pause(id: string): void {
    if (!this.supportsFlowControl) {
      return
    }
    this.paused.add(id)
    this.client.notify('pausePty', { sessionId: id })
  }

  resume(id: string): void {
    this.resumesOwedOnReconnect.delete(id)
    if (!this.supportsFlowControl) {
      return
    }
    this.paused.delete(id)
    this.client.notify('resumePty', { sessionId: id })
  }

  // Backgrounding is a delivery hint for daemon keep-tail thinning.
  setBackgrounded(id: string, background: boolean): void {
    if (!this.supportsFlowControl) {
      return
    }
    // Why: preserved daemons without a sequence-safe, faithful serializer cannot heal a thinned stream.
    // Why also gate on 2031 (#9993): backgrounding is what hands transient-fact scan
    // authority to the daemon. A pre-v29 daemon can announce a 2031 subscribe but never
    // retract it, so a TUI exiting while hidden would strand the subscription and the
    // next theme flip would inject CSI 997 into its replacement shell. Declining to
    // background keeps main's scanner — which emits both facts — authoritative.
    const safeBackground = this.canDelegateBackground && background
    if (safeBackground) {
      this.backgrounded.add(id)
    } else {
      this.backgrounded.delete(id)
    }
    this.client.notify('setSessionBackground', { sessionId: id, background: safeBackground })
  }

  /** Holds these sessions back; the returned call lets go of those this one newly held. */
  holdAll(ids: Iterable<string>): () => void {
    const held = [...ids].filter((id) => !this.paused.has(id))
    held.forEach((id) => this.pause(id))
    return () => held.forEach((id) => this.resume(id))
  }

  /** A lost connection drops the daemon's pauses; each one's resume is sent after reconnecting. */
  owePausedResumes(): void {
    for (const id of this.paused) {
      this.resumesOwedOnReconnect.add(id)
    }
    this.paused.clear()
  }

  resumeAllPaused(): void {
    for (const id of this.paused) {
      this.client.notify('resumePty', { sessionId: id })
    }
  }

  flushOwedResumes(): void {
    if (this.resumesOwedOnReconnect.size === 0) {
      return
    }
    for (const id of this.resumesOwedOnReconnect) {
      // Unknown-session resumes are harmless; a paused survivor otherwise waits for its failsafe.
      this.client.notify('resumePty', { sessionId: id })
    }
    this.resumesOwedOnReconnect.clear()
  }

  resyncBackgrounded(): void {
    for (const id of this.backgrounded) {
      this.client.notify('setSessionBackground', { sessionId: id, background: true })
    }
  }

  forget(id: string): void {
    this.paused.delete(id)
    this.resumesOwedOnReconnect.delete(id)
    this.backgrounded.delete(id)
  }

  clearPauses(): void {
    this.paused.clear()
    this.resumesOwedOnReconnect.clear()
  }
}
