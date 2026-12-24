import { OrcaRuntimeWithScheduleWaitBlockedCheck } from '../wait/terminal-wait-blocked-checks'
import type { TerminalSideEffectFact } from '../../../../shared/terminal/output/terminal-side-effect-facts'
import {
  Mode2031SubscriberWatch,
  readMode2031Subscriber,
  retireHeadlessMode2031
} from './mode-2031-subscriber-watch'

export abstract class OrcaRuntimeWithMode2031Subscriptions extends OrcaRuntimeWithScheduleWaitBlockedCheck {
  protected abstract recordTerminalSideEffectFact(ptyId: string, fact: TerminalSideEffectFact): void

  protected readonly mode2031Subscribers = new Mode2031SubscriberWatch({
    readForeground: (ptyId) => readMode2031Subscriber(this.ptyController, ptyId),
    retire: (ptyId) => {
      // Its DECSET may still wait on an unfinished tail; resolved after this it would re-subscribe whoever is in
      // front. The daemon scans the same bytes (as authority or shadow), so it drops its deferred decision too.
      this.ptyTitleTrackersByPtyId.get(ptyId)?.tracker.cancelPendingMode2031Subscribe()
      this.ptyController?.retireMode2031Pending?.(ptyId)
      retireHeadlessMode2031(this.headlessTerminals.get(ptyId))
      this.recordTerminalSideEffectFact(ptyId, { kind: '2031-retired' })
    }
  })

  /** Main's scan or the daemon's fact saw DECSET/DECRST 2031; the program in front now is the subscriber. */
  protected noteMode2031Subscription(ptyId: string, subscribed: boolean): void {
    if (subscribed) {
      this.mode2031Subscribers.noteSubscribed(ptyId)
    } else {
      this.mode2031Subscribers.forget(ptyId)
    }
    this.recordTerminalSideEffectFact(ptyId, {
      kind: subscribed ? '2031-subscribe' : '2031-unsubscribe'
    })
  }
}
