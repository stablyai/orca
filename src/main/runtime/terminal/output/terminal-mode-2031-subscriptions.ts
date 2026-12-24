import { OrcaRuntimeWithScheduleWaitBlockedCheck } from '../wait/terminal-wait-blocked-checks'
import type { TerminalSideEffectFact } from '../../../../shared/terminal/output/terminal-side-effect-facts'
import {
  Mode2031SubscriberWatch,
  readMode2031Subscriber,
  setHeadlessMode2031
} from './mode-2031-subscriber-watch'

export abstract class OrcaRuntimeWithMode2031Subscriptions extends OrcaRuntimeWithScheduleWaitBlockedCheck {
  protected abstract recordTerminalSideEffectFact(ptyId: string, fact: TerminalSideEffectFact): void

  protected readonly mode2031Subscribers = new Mode2031SubscriberWatch({
    readForeground: (ptyId) => readMode2031Subscriber(this.ptyController, ptyId),
    retire: (ptyId) => {
      const entry = this.ptyTitleTrackersByPtyId.get(ptyId)
      if (entry) {
        // No viewer re-seeds a subscription whose program left.
        entry.mode2031Subscribed = false
        // Its DECSET may still wait on an unfinished tail; resolved after this it would re-subscribe whoever is in
        // front.
        entry.tracker.cancelPendingMode2031Subscribe()
      }
      // The daemon scans the same bytes (as authority or shadow), so it drops its deferred decision too.
      this.ptyController?.retireMode2031Pending?.(ptyId)
      setHeadlessMode2031(this.headlessTerminals.get(ptyId), false)
      this.recordTerminalSideEffectFact(ptyId, { kind: '2031-retired' })
    }
  })

  /** Main sees every subscribe/withdraw (its own scan or the daemon's fact): the program in front now is the
   *  subscriber, and the standing state is what viewers re-seed from after a reattach, remount, reveal or reload. */
  protected noteMode2031Subscription(ptyId: string, subscribed: boolean): void {
    if (subscribed) {
      this.mode2031Subscribers.noteSubscribed(ptyId)
    } else {
      this.mode2031Subscribers.forget(ptyId)
    }
    const entry = subscribed
      ? this.getOrCreatePtyTitleTrackerEntry(ptyId)
      : this.ptyTitleTrackersByPtyId.get(ptyId)
    if (entry) {
      entry.mode2031Subscribed = subscribed
    }
    this.recordTerminalSideEffectFact(ptyId, {
      kind: subscribed ? '2031-subscribe' : '2031-unsubscribe'
    })
  }

  /** Paired viewers re-seed their 2031 registry from the state published with each snapshot. */
  isPtyMode2031Subscribed(ptyId: string): boolean {
    return this.ptyTitleTrackersByPtyId.get(ptyId)?.mode2031Subscribed === true
  }

  /** Only the emulator that drew an image can say what 2031 was at its seq; a renderer image says nothing.
   *  A daemon's emulator never hears of a retirement, so main's record vetoes it. A disagreement otherwise
   *  means main has not read the image's bytes yet, and their fact follows; it only errs toward unsubscribed. */
  protected withMode2031AtImage<T extends { mode2031Subscribed?: boolean }>(
    ptyId: string,
    snapshot: T
  ): T {
    return snapshot.mode2031Subscribed === true && !this.isPtyMode2031Subscribed(ptyId)
      ? { ...snapshot, mode2031Subscribed: false }
      : snapshot
  }

  /** A restarted main learns a standing subscription from the daemon's emulator on reattach.
   *  Only a proven subscription seeds: a resumed or older daemon's silence is not a withdrawal. */
  seedPtyMode2031Subscription(ptyId: string): void {
    const entry = this.getOrCreatePtyTitleTrackerEntry(ptyId)
    // Main's own record is newer than the daemon's emulator, which never hears of a retirement and can
    // predate a withdrawal or reset main already read; it also keeps the subscriber main watched subscribe.
    if (entry.mode2031Subscribed !== undefined) {
      return
    }
    entry.mode2031Subscribed = true
    // Output that arrived during the reattach may already have built main's model, which no seed rewrites.
    setHeadlessMode2031(this.headlessTerminals.get(ptyId), true)
    this.mode2031Subscribers.noteRestored(ptyId)
  }
}
