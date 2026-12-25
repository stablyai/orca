// The accepts made on this computer, each owed one share-list read that waits on Orca Cloud for the
// host's offer to this device, plus per-session retry backoff while an accept stays unanswered.
import type { SharedBotHostEntry } from './shared-bot-host-store'
import type { SharedBotOfferWait } from './shared-bots-cloud'
import {
  ACCEPT_RETRY_BACKOFF_MS,
  nextPairingStep,
  shareChangedForAccept,
  sharedBotsPollMs,
  type MineShare,
  type PairingStep
} from './shared-bot-pairing'

export class SharedBotOfferWaits {
  private readonly accepting = new Set<string>()
  // One share per read, oldest accept first.
  private readonly owed: SharedBotOfferWait[] = []
  // Unanswered accepts per share in this session; resets on offline, share change, manual accept, or connect.
  private readonly attempts = new Map<string, number>()

  accepted(entry: Pick<SharedBotHostEntry, 'shareId' | 'deviceKey'>): void {
    this.accepting.add(entry.shareId)
    this.owed.push({ shareId: entry.shareId, devicePublicKey: entry.deviceKey.publicKeyB64 })
    const next = Math.min(
      (this.attempts.get(entry.shareId) ?? 0) + 1,
      ACCEPT_RETRY_BACKOFF_MS.length
    )
    this.attempts.set(entry.shareId, next)
  }

  /** Next pairing step using this session's accept backoff; clears backoff once a credential connects. */
  nextStep(
    entry: SharedBotHostEntry,
    share: Pick<MineShare, 'hostOnline'>,
    now: number
  ): PairingStep {
    const step = nextPairingStep(entry, share, now, this.attempts.get(entry.shareId) ?? 0)
    if (step.kind === 'connect') {
      this.attempts.delete(entry.shareId)
    }
    return step
  }

  /** Indexes the cloud's list and resets backoff for removed, offline, or changed shares. */
  applyMine(
    previous: ReadonlyMap<string, MineShare> | null,
    shares: readonly MineShare[]
  ): Map<string, MineShare> {
    const next = new Map(shares.map((share) => [share.shareId, share]))
    for (const shareId of this.attempts.keys()) {
      const share = next.get(shareId)
      const before = previous?.get(shareId)
      if (!share || !share.hostOnline || (before && shareChangedForAccept(before, share))) {
        this.attempts.delete(shareId)
      }
    }
    return next
  }

  resetBackoff(shareId: string): void {
    this.attempts.delete(shareId)
  }

  clearBackoff(): void {
    this.attempts.clear()
  }

  /** The wait the next read carries, if an accept is owed one. */
  take(): SharedBotOfferWait | undefined {
    return this.owed.shift()
  }

  /** That read and its dial settled: live, or away until the usual pace finds the offer. */
  settled(wait: SharedBotOfferWait | undefined): void {
    if (wait) {
      this.accepting.delete(wait.shareId)
    }
  }

  connecting(shareId: string, link: string): boolean {
    return link !== 'live' && this.accepting.has(shareId)
  }

  /** The next read's delay: at once while an accept is owed its wait, else the usual pace. */
  nextReadMs(...usual: Parameters<typeof sharedBotsPollMs<SharedBotHostEntry>>): number | null {
    return this.owed.length > 0 ? 0 : sharedBotsPollMs(...usual)
  }
}
